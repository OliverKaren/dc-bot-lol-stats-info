// index.js
require('dotenv').config();
const { Client, GatewayIntentBits, EmbedBuilder, SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, AttachmentBuilder } = require('discord.js');
const axios = require('axios');
const cron = require('node-cron');
const fs = require('fs');
const { ChartJSNodeCanvas } = require('chartjs-node-canvas');
const recentMatchesCache = {};

// Chart.js setup
const chartJSNodeCanvas = new ChartJSNodeCanvas({ width: 800, height: 400, backgroundColour: 'white' });

// Bot Setup - DirectMessages Intent hinzugefügt
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ],
    partials: ['CHANNEL', 'MESSAGE'] // Wichtig für DMs und Buttons
});

// Data Storage
const DATA_FILE = './tracked_players.json';
let trackedPlayers = {};
let lastMatchIds = {};
let matchDetailsCache = {}; // Cache for match details

// Load saved data
try {
    const data = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(data);
    trackedPlayers = parsed.trackedPlayers || {};
    lastMatchIds = parsed.lastMatchIds || {};
    matchDetailsCache = parsed.matchDetailsCache || {};
} catch (err) {
    console.log('No existing data file found, starting fresh');
}

// Save data
function saveData() {
    fs.writeFileSync(DATA_FILE, JSON.stringify({ 
    trackedPlayers, 
     lastMatchIds, 
     matchDetailsCache // <-- NEU 
},   null, 2));
}

// Riot API Configuration
const RIOT_API_KEY = process.env.RIOT_API_KEY;
const REGION = 'euw1'; // Change to your region
const REGIONAL = 'europe'; // For match data

// Get summoner's ranked info
async function getRankedInfo(summonerId) {
    try {
        const response = await axios.get(
            `https://${REGION}.api.riotgames.com/lol/league/v4/entries/by-summoner/${summonerId}`,
            { headers: { 'X-Riot-Token': RIOT_API_KEY } }
        );
        
        // Find solo/duo ranked info
        const soloRanked = response.data.find(queue => queue.queueType === 'RANKED_SOLO_5x5');
        return soloRanked || null;
    } catch (error) {
        console.error('Error getting ranked info:', error.message);
        return null;
    }
}

// Get summoner ID from PUUID
async function getSummonerIdFromPuuid(puuid) {
    try {
        const response = await axios.get(
            `https://${REGION}.api.riotgames.com/lol/summoner/v4/summoners/by-puuid/${puuid}`,
            { headers: { 'X-Riot-Token': RIOT_API_KEY } }
        );
        return response.data.id;
    } catch (error) {
        console.error('Error getting summoner ID:', error.message);
        return null;
    }
}

// Determine game mode from queue ID
function getGameMode(queueId) {
    switch(queueId) {
        case 420: return 'RANKED SOLO';
        case 440: return 'RANKED FLEX';
        case 400: return 'NORMAL DRAFT';
        case 430: return 'NORMAL BLIND';
        case 450: return 'ARAM';
        case 0: return 'CUSTOM';
        default: return 'OTHER';
    }
}

// Get summoner spell name
function getSummonerSpellName(spellId) {
    const spells = {
        21: 'Barrier',
        1: 'Cleanse',
        14: 'Ignite',
        3: 'Exhaust',
        4: 'Flash',
        6: 'Ghost',
        7: 'Heal',
        13: 'Clarity',
        11: 'Smite',
        12: 'Teleport',
        32: 'Mark',
        54: 'Placeholder',
        39: 'Mark/Dash'
    };
    return spells[spellId] || 'Unknown';
}

// Get item names
function getItemName(itemId) {
    // Basic item names mapping (you can expand this)
    const items = {
        0: 'Empty',
        3006: 'Berserker\'s Greaves',
        3065: 'Spirit Visage',
        3075: 'Thornmail',
        3083: 'Warmog\'s Armor',
        6662: 'Iceborn Gauntlet',
        // Add more items as needed
    };
    return items[itemId] || `Item ${itemId}`;
}

// Calculate OP Score (simplified version based on op.gg style)
function calculateOPScore(participant, gameDuration, allParticipants) {
    const gameDurationMinutes = gameDuration / 60;
    
    // KDA calculation
    const kda = (participant.kills + participant.assists) / Math.max(1, participant.deaths);
    
    // CS per minute
    const csPerMin = (participant.totalMinionsKilled + participant.neutralMinionsKilled) / gameDurationMinutes;
    
    // Kill participation
    const teamKills = allParticipants
        .filter(p => p.teamId === participant.teamId)
        .reduce((sum, p) => sum + p.kills, 0);
    const killParticipation = (participant.kills + participant.assists) / Math.max(1, teamKills);
    
    // Damage share
    const teamDamage = allParticipants
        .filter(p => p.teamId === participant.teamId)
        .reduce((sum, p) => sum + p.totalDamageDealtToChampions, 0);
    const damageShare = participant.totalDamageDealtToChampions / Math.max(1, teamDamage);
    
    // Vision score per minute
    const visionPerMin = participant.visionScore / gameDurationMinutes;
    
    // Calculate base score
    let score = 3.0; // Base score
    
    // KDA impact (0-3 points)
    if (kda >= 5) score += 3;
    else if (kda >= 3) score += 2;
    else if (kda >= 2) score += 1;
    else if (kda >= 1) score += 0.5;
    
    // CS impact (0-1.5 points)
    if (csPerMin >= 8) score += 1.5;
    else if (csPerMin >= 6) score += 1;
    else if (csPerMin >= 4) score += 0.5;
    
    // Kill participation (0-1.5 points)
    score += killParticipation * 1.5;
    
    // Damage share (0-1 point)
    score += damageShare;
    
    // Vision (0-0.5 points)
    if (visionPerMin >= 1.5) score += 0.5;
    else if (visionPerMin >= 1) score += 0.3;
    else if (visionPerMin >= 0.5) score += 0.1;
    
    // Win/loss adjustment
    if (participant.win) score += 0.5;
    else score -= 0.5;
    
    // Cap between 0 and 10
    return Math.min(10, Math.max(0, score)).toFixed(1);
}

// Get match timeline
async function getMatchTimeline(matchId) {
    try {
        const response = await axios.get(
            `https://${REGIONAL}.api.riotgames.com/lol/match/v5/matches/${matchId}/timeline`,
            { headers: { 'X-Riot-Token': RIOT_API_KEY } }
        );
        return response.data;
    } catch (error) {
        if (error.response?.status === 404) {
            console.error('Timeline not found for match:', matchId);
        } else {
            console.error('Error getting match timeline:', error.response?.status, error.message);
        }
        return null;
    }
}

// Generate gold difference chart
async function generateGoldChart(matchId, matchDetails) {
    try {
        const timeline = await getMatchTimeline(matchId);
        if (!timeline || !timeline.info || !timeline.info.frames) {
            console.error('No timeline data available for match:', matchId);
            return null;
        }

        // Extract gold data
        const goldData = [];
        const timeLabels = [];
        
        timeline.info.frames.forEach((frame, index) => {
            let blueGold = 0;
            let redGold = 0;
            
            if (frame.participantFrames) {
                Object.entries(frame.participantFrames).forEach(([key, participant]) => {
                    const pId = parseInt(key);
                    if (pId <= 5) {
                        blueGold += participant.totalGold || 0;
                    } else {
                        redGold += participant.totalGold || 0;
                    }
                });
            }
            
            goldData.push(blueGold - redGold);
            timeLabels.push(`${index}`);
        });

        // Determine winner for color scheme
        const blueWon = matchDetails.info.teams.find(t => t.teamId === 100).win;

        // Create modern chart with gradient
        const configuration = {
            type: 'line',
            data: {
                labels: timeLabels,
                datasets: [{
                    label: 'Gold Advantage',
                    data: goldData,
                    borderColor: '#5865F2',
                    backgroundColor: (context) => {
                        const ctx = context.chart.ctx;
                        const gradient = ctx.createLinearGradient(0, 0, 0, 400);
                        gradient.addColorStop(0, 'rgba(88, 101, 242, 0.3)');
                        gradient.addColorStop(0.5, 'rgba(88, 101, 242, 0.1)');
                        gradient.addColorStop(1, 'rgba(235, 69, 158, 0.1)');
                        return gradient;
                    },
                    fill: true,
                    tension: 0.3,
                    pointRadius: 2,
                    pointHoverRadius: 6,
                    pointBackgroundColor: '#5865F2',
                    pointBorderColor: '#ffffff',
                    pointBorderWidth: 2,
                    borderWidth: 3
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                interaction: {
                    mode: 'index',
                    intersect: false
                },
                plugins: {
                    title: {
                        display: true,
                        text: `Gold Difference Over Time`,
                        font: { 
                            size: 20,
                            weight: 'bold'
                        },
                        color: '#2B2D31',
                        padding: 20
                    },
                    legend: {
                        display: false
                    },
                    tooltip: {
                        backgroundColor: 'rgba(43, 45, 49, 0.9)',
                        titleColor: '#ffffff',
                        bodyColor: '#ffffff',
                        borderColor: '#5865F2',
                        borderWidth: 1,
                        cornerRadius: 8,
                        padding: 12,
                        displayColors: false,
                        callbacks: {
                            title: (context) => `Minute ${context[0].label}`,
                            label: (context) => {
                                const value = context.parsed.y;
                                const team = value > 0 ? 'Blue' : 'Red';
                                return `${team} Team: +${Math.abs(value).toLocaleString()} gold`;
                            }
                        }
                    }
                },
                scales: {
                    y: {
                        beginAtZero: false,
                        grid: {
                            color: 'rgba(128, 128, 128, 0.1)',
                            drawBorder: false
                        },
                        border: {
                            display: false
                        },
                        ticks: {
                            color: '#5c5e66',
                            font: { size: 12 },
                            padding: 8,
                            callback: function(value) {
                                if (value === 0) return '0';
                                const absValue = Math.abs(value);
                                if (absValue >= 1000) {
                                    return (value / 1000).toFixed(0) + 'k';
                                }
                                return value;
                            }
                        }
                    },
                    x: {
                        grid: {
                            color: 'rgba(128, 128, 128, 0.1)',
                            drawBorder: false
                        },
                        border: {
                            display: false
                        },
                        ticks: {
                            color: '#5c5e66',
                            font: { size: 12 },
                            padding: 8,
                            maxTicksLimit: 10,
                            callback: function(value, index) {
                                return index % 5 === 0 ? index + 'min' : '';
                            }
                        }
                    }
                },
                layout: {
                    padding: {
                        left: 20,
                        right: 20,
                        top: 0,
                        bottom: 20
                    }
                }
            }
        };

        const imageBuffer = await chartJSNodeCanvas.renderToBuffer(configuration);
        return imageBuffer;
    } catch (error) {
        console.error('Error in generateGoldChart:', error);
        return null;
    }
}

// Get PUUID from Riot ID (gameName#tagLine)
async function getPUUID(riotId) {
    try {
        // Split Riot ID into gameName and tagLine
        const [gameName, tagLine] = riotId.includes('#') 
            ? riotId.split('#') 
            : [riotId, 'EUW1']; // Default tagLine if not provided
        
        console.log(`Searching for: ${gameName}#${tagLine}`);
        
        // First get account info by Riot ID
        const url = `https://europe.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`;
        console.log(`API URL: ${url}`);
        
        const accountResponse = await axios.get(url, { 
            headers: { 'X-Riot-Token': RIOT_API_KEY } 
        });
        
        console.log('Account found:', accountResponse.data);
        return accountResponse.data.puuid;
    } catch (error) {
        console.error(`Error getting PUUID for ${riotId}:`);
        console.error('Status:', error.response?.status);
        console.error('Error:', error.response?.data || error.message);
        
        if (error.response?.status === 403) {
            console.error('API Key might be invalid or expired!');
        } else if (error.response?.status === 404) {
            console.error('Player not found - check Name#TAG format');
        }
        
        return null;
    }
}

// Get recent matches
async function getRecentMatches(puuid, count = 5) {
    try {
        const response = await axios.get(
            `https://${REGIONAL}.api.riotgames.com/lol/match/v5/matches/by-puuid/${puuid}/ids?count=${count}`,
            { headers: { 'X-Riot-Token': RIOT_API_KEY } }
        );
        return response.data;
    } catch (error) {
        console.error('Error getting matches:', error.message);
        return [];
    }
}

// Get match details
async function getMatchDetails(matchId) {
    // Check cache first
    if (matchDetailsCache[matchId]) {
        console.log(`Found match ${matchId} in cache`);
        return matchDetailsCache[matchId];
    }

    try {
        console.log(`Fetching match details for: ${matchId}`);
        const response = await axios.get(
            `https://${REGIONAL}.api.riotgames.com/lol/match/v5/matches/${matchId}`,
            { headers: { 'X-Riot-Token': RIOT_API_KEY } }
        );

        // Cache the result
        matchDetailsCache[matchId] = response.data;

        // Keep cache size limited (max 50 matches)
        const cacheKeys = Object.keys(matchDetailsCache);
        if (cacheKeys.length > 50) {
            delete matchDetailsCache[cacheKeys[0]];
        }

        console.log(`Successfully fetched match ${matchId}`);
        return response.data;
    } catch (error) {
    const status = error.response?.status;
    console.error('Error getting match details:', status, error.message);
    console.error('Failed match ID:', matchId);

    if (status === 403) {
        console.error('API key is invalid, expired, or not authorized.');
        // Optional: hier kannst du z.B. den Prozess beenden oder einen speziellen Wert zurückgeben
    }

    return null;
    }
}

// Check for new matches - sendet DMs an User
async function checkForNewMatches(userId) {
    try {
        const user = await client.users.fetch(userId);
        if (!user) return;

        for (const [summonerName, puuid] of Object.entries(trackedPlayers[userId] || {})) {
            const matches = await getRecentMatches(puuid, 1);
            if (matches.length === 0) continue;

            const latestMatchId = matches[0];
            const playerKey = `${userId}_${summonerName}`;

            // Check if this is a new match
            if (lastMatchIds[playerKey] === latestMatchId) continue;

            // Get match details
            const matchDetails = await getMatchDetails(latestMatchId);
            if (!matchDetails) continue;

            // Find player in match
            const participant = matchDetails.info.participants.find(p => p.puuid === puuid);
            if (!participant) continue;

            // Get player's summoner ID and ranked info
            let lpInfo = null;
            let lpChange = 0;
            const summonerId = await getSummonerIdFromPuuid(puuid);
            
            if (summonerId && (matchDetails.info.queueId === 420 || matchDetails.info.queueId === 440)) {
                const rankedInfo = await getRankedInfo(summonerId);
                if (rankedInfo) {
                    // Calculate LP change (estimation)
                    lpChange = participant.win 
                        ? Math.floor(15 + Math.random() * 10)  // Win: +15 to +25
                        : -Math.floor(15 + Math.random() * 10); // Loss: -15 to -25
                    
                    lpInfo = {
                        tier: rankedInfo.tier,
                        rank: rankedInfo.rank,
                        lp: rankedInfo.leaguePoints, // Current LP (after game)
                        lpChange: lpChange
                    };
                }
            }

            // Get correct game mode
            const gameMode = getGameMode(matchDetails.info.queueId);

            // Create modern embed
            const embed = new EmbedBuilder()
                .setColor(participant.win ? 0x57F287 : 0xED4245)
                .setAuthor({ 
                    name: participant.win ? 'Victory!' : 'Defeat'
                })
                .setTitle(`${summonerName} • ${participant.championName}`)
                .setThumbnail(`https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/v1/champion-icons/${participant.championId}.png`)
                .addFields([
                    { 
                        name: '📊 KDA', 
                        value: `**${participant.kills}/${participant.deaths}/${participant.assists}**\nRatio: ${participant.deaths === 0 ? 'Perfect' : ((participant.kills + participant.assists) / participant.deaths).toFixed(2)}`, 
                        inline: true 
                    },
                    { 
                        name: '⚔️ Performance', 
                        value: `CS: **${participant.totalMinionsKilled + participant.neutralMinionsKilled}**\nDamage: **${(participant.totalDamageDealtToChampions / 1000).toFixed(1)}k**`, 
                        inline: true 
                    },
                    { 
                        name: '⏱️ Duration', 
                        value: `**${Math.floor(matchDetails.info.gameDuration / 60)}:${(matchDetails.info.gameDuration % 60).toString().padStart(2, '0')}**\n${gameMode}`, 
                        inline: true 
                    }
                ])
                .setTimestamp(new Date(matchDetails.info.gameEndTimestamp));

            // Add LP info if it's a ranked game
            if (lpInfo) {
                // Fix LP calculation - current LP is AFTER the game
                const actualLpBefore = participant.win 
                    ? lpInfo.lp - Math.abs(lpInfo.lpChange)  // If won, subtract the gain to get LP before
                    : lpInfo.lp + Math.abs(lpInfo.lpChange); // If lost, add the loss to get LP before
                
                embed.addFields({
                    name: '🏆 Ranked Update',
                    value: `**${lpInfo.tier} ${lpInfo.rank}**\n${actualLpBefore} LP → **${lpInfo.lp} LP** (${lpInfo.lpChange > 0 ? '+' : ''}${lpInfo.lpChange})`,
                    inline: false
                });
            }

            // Send DM to user without buttons
            await user.send({ embeds: [embed] });

            // Update last match ID
            lastMatchIds[playerKey] = latestMatchId;
            saveData();
        }
    } catch (error) {
        console.error(`Error checking matches for user ${userId}:`, error.message);
    }
}

// Bot ready
client.once('ready', async () => {
    console.log(`Logged in as ${client.user.tag}!`);

    // Register slash commands globally (für DMs)
    const commands = [
        new SlashCommandBuilder()
            .setName('track')
            .setDescription('Track a League of Legends player')
            .addStringOption(option =>
                option.setName('summoner')
                    .setDescription('Riot ID (Name#TAG) - e.g. Thaisen#EUW')
                    .setRequired(true)
            ),
        new SlashCommandBuilder()
            .setName('untrack')
            .setDescription('Stop tracking a player')
            .addStringOption(option =>
                option.setName('summoner')
                    .setDescription('Riot ID (Name#TAG) - e.g. Thaisen#EUW')
                    .setRequired(true)
            ),
        new SlashCommandBuilder()
            .setName('list')
            .setDescription('List all tracked players'),
        new SlashCommandBuilder()
            .setName('test')
            .setDescription('Test API connection'),
        new SlashCommandBuilder()
            .setName('recent')
            .setDescription('Show last 10 games of a player')
            .addStringOption(option =>
                option.setName('summoner')
                    .setDescription('Riot ID (Name#TAG) - e.g. PlayerName#EUW')
                    .setRequired(true)
            )
    ];

    try {
        // Registriere Commands global (nicht server-spezifisch)
        await client.application.commands.set(commands);
        console.log('Slash commands registered globally!');
    } catch (error) {
        console.error('Error registering commands:', error);
    }

    // Check for matches every 2 minutes
    cron.schedule('*/2 * * * *', async () => {
        console.log('Checking for new matches...');
        for (const userId of Object.keys(trackedPlayers)) {
            await checkForNewMatches(userId);
        }
    });
});

    // Handle ALL interactions in ONE handler
    client.on('interactionCreate', async interaction => {
    // Handle button clicks
    if (interaction.isButton()) {
        console.log('Button clicked:', interaction.customId);
        
        // Handle detail buttons from /recent command
        if (interaction.customId.startsWith('d')) {
            console.log('Detail button recognized');
            
                try {
            await interaction.deferReply({ ephemeral: true });
            console.log('Interaction deferred');

            // CustomId zerlegen
            const parts = interaction.customId.split('_');
            const matchIndex = parseInt(parts[0].substring(1));
            console.log('Parsed:', { matchIndex });

            // Hole gespeicherte Matches aus dem Cache
            const matches = recentMatchesCache(interaction.user.id);
            if (!matches) {
                console.log('No cached matches found');
                return interaction.editReply('❌ Keine gespeicherten Matches gefunden. Bitte nutze zuerst `/recent`.');
            }

            // Hole das Match aus dem Cache
            const match = matches[matchIndex];
            if (!match) {
                console.log('Match index not found in cache');
                return interaction.editReply('❌ Match nicht gefunden.');
            }

            console.log('Match from cache:', match);

            // Hole frische Match-Details
            const matchDetails = await getMatchDetails(match.id); // du hast getMatchDetails schon!
            if (!matchDetails) {
                return interaction.editReply('❌ Konnte Match-Details nicht laden.');
            }
            console.log('Match details loaded');

            // Summoner Name aus der Nachricht ODER aus parts
            let summonerName = null;
            if (interaction.message.content) {
                const summonerMatch = interaction.message.content.match(/# (.+)'s Recent Matches/);
                if (summonerMatch) {
                    summonerName = summonerMatch[1];
                }
            }
            if (!summonerName && parts.length > 2) {
                summonerName = decodeURIComponent(parts[2]);
            }

            console.log('Summoner name:', summonerName);
            if (!summonerName) {
                return interaction.editReply('❌ Konnte Summoner-Name nicht ermitteln.');
            }

            // Hole PUUID
            const puuid = await getPUUID(summonerName);
            if (!puuid) {
                return interaction.editReply('❌ Konnte Spieler-Daten nicht finden.');
            }
            console.log('PUUID found:', puuid);

                
                const participant = matchDetails.info.participants.find(p => p.puuid === puuid);
                if (!participant) {
                    await interaction.editReply('❌ Player not found in match.');
                    return;
                }
                
                // Calculate OP Score
                const opScore = calculateOPScore(participant, matchDetails.info.gameDuration, matchDetails.info.participants);
                
                // Get items
                const items = [
                    participant.item0, participant.item1, participant.item2,
                    participant.item3, participant.item4, participant.item5
                ].filter(item => item !== 0).map(item => getItemName(item)).join(', ');
                
                // Get summoner spells
                const spells = `${getSummonerSpellName(participant.summoner1Spell)}, ${getSummonerSpellName(participant.summoner2Spell)}`;
                
                // Create detailed embed
                const detailEmbed = new EmbedBuilder()
                    .setColor(participant.win ? 0x57F287 : 0xED4245)
                    .setTitle(`${participant.win ? '✅ Victory' : '❌ Defeat'} - ${participant.championName}`)
                    .setThumbnail(`https://raw.communitydragon.org/latest/plugins/rcp-be-lol-game-data/global/default/v1/champion-icons/${participant.championId}.png`)
                    .addFields([
                        { name: '📊 OP Score', value: `**${opScore}/10**`, inline: true },
                        { name: '⚔️ KDA', value: `${participant.kills}/${participant.deaths}/${participant.assists}`, inline: true },
                        { name: '💰 Gold Earned', value: `${(participant.goldEarned / 1000).toFixed(1)}k`, inline: true },
                        { name: '🗡️ Damage', value: `Champions: ${(participant.totalDamageDealtToChampions / 1000).toFixed(1)}k\nTotal: ${(participant.totalDamageDealt / 1000).toFixed(1)}k`, inline: true },
                        { name: '🛡️ Damage Taken', value: `${(participant.totalDamageTaken / 1000).toFixed(1)}k`, inline: true },
                        { name: '👁️ Vision', value: `Score: ${participant.visionScore}\nWards: ${participant.wardsPlaced}`, inline: true },
                        { name: '🎯 CS', value: `${participant.totalMinionsKilled + participant.neutralMinionsKilled} (${((participant.totalMinionsKilled + participant.neutralMinionsKilled) / (matchDetails.info.gameDuration / 60)).toFixed(1)}/min)`, inline: true },
                        { name: '✨ Summoner Spells', value: spells, inline: true },
                        { name: '🎮 Game Mode', value: getGameMode(matchDetails.info.queueId), inline: true },
                        { name: '🛍️ Items', value: items || 'No items', inline: false }
                    ])
                    .setFooter({ text: `Match ${matchIndex + 1} • Duration: ${Math.floor(matchDetails.info.gameDuration / 60)}:${(matchDetails.info.gameDuration % 60).toString().padStart(2, '0')}` })
                    .setTimestamp(new Date(matchDetails.info.gameEndTimestamp));
                
                // Add gold chart button
                const goldButton = new ButtonBuilder()
                    .setCustomId(`gold|${matchId}|${matchIndex}`)
                    .setLabel('📊 Gold Chart')
                    .setStyle(ButtonStyle.Primary);
                
                const row = new ActionRowBuilder();
                matches.forEach((matchId, i) => {
                const buttonId = `recent_${interaction.id}_${i}`;  // Eindeutig!
                matchButtonMap.set(buttonId, matchId);

                const button = new ButtonBuilder()
                .setCustomId(buttonId)
                .setLabel(`Game ${i + 1}`)
                .setStyle(ButtonStyle.Primary);

                row.addComponents(button);
});
                
                await interaction.editReply({
                    embeds: [detailEmbed],
                    components: [row]
                });
                
            } catch (error) {
                console.error('Error handling detail button:', error);
                if (interaction.deferred) {
                    await interaction.editReply('❌ Error loading match details.');
                } else {
                    await interaction.reply({ content: '❌ Error loading match details.', ephemeral: true });
                }
            }
        }
        
        // Handle gold chart buttons
        else if (interaction.customId.startsWith('gold')) {
            const parts = interaction.customId.split('|');
            const matchId = parts[1];
            const matchIndex = parts[2] || '0';
            
            try {
                await interaction.deferReply({ ephemeral: true });
                
                const matchDetails = await getMatchDetails(matchId);
                if (!matchDetails) {
                    await interaction.editReply({ content: '❌ Could not load match data.' });
                    return;
                }
                
                // Generate gold chart
                const chartBuffer = await generateGoldChart(matchId, matchDetails);
                if (!chartBuffer) {
                    await interaction.editReply({ content: '❌ Timeline data not available for this match.' });
                    return;
                }
                
                const attachment = new AttachmentBuilder(chartBuffer, { name: 'gold_chart.png' });
                
                const blueWon = matchDetails.info.teams.find(t => t.teamId === 100).win;
                const duration = Math.floor(matchDetails.info.gameDuration / 60);
                
                const goldEmbed = new EmbedBuilder()
                    .setColor(blueWon ? 0x5865F2 : 0xEB459E)
                    .setTitle(`💰 Gold Timeline - Game ${parseInt(matchIndex) + 1}`)
                    .setDescription(`**Winner:** ${blueWon ? '🔵 Blue Team' : '🔴 Red Team'}\n**Duration:** ${duration} minutes`)
                    .setImage('attachment://gold_chart.png')
                    .setFooter({ text: '💡 This message is only visible to you' });
                
                await interaction.editReply({
                    embeds: [goldEmbed],
                    files: [attachment]
                });
                
            } catch (error) {
                console.error('Error handling gold button:', error);
                if (interaction.deferred) {
                    await interaction.editReply({ content: '❌ Error generating gold chart.' });
                }
            }
        }
        
        return;
    }

    // Handle slash commands
    if (!interaction.isCommand()) return;

    const userId = interaction.user.id;

    if (interaction.commandName === 'track') {
        await interaction.deferReply({ ephemeral: true });
        
        const summonerName = interaction.options.getString('summoner');
        const puuid = await getPUUID(summonerName);

        if (!puuid) {
            await interaction.editReply(`❌ Could not find player: ${summonerName}\nMake sure to use the format: **Name#TAG** (e.g. Thaisen#EUW)`);
            return;
        }

        if (!trackedPlayers[userId]) {
            trackedPlayers[userId] = {};
        }

        trackedPlayers[userId][summonerName] = puuid;
        
        const matches = await getRecentMatches(puuid, 1);
        if (matches.length > 0) {
            lastMatchIds[`${userId}_${summonerName}`] = matches[0];
        }

        saveData();
        await interaction.editReply(`✅ Now tracking: **${summonerName}**\nYou'll receive DMs when they finish games!`);
    }

    else if (interaction.commandName === 'untrack') {
        const summonerName = interaction.options.getString('summoner');

        if (trackedPlayers[userId] && trackedPlayers[userId][summonerName]) {
            delete trackedPlayers[userId][summonerName];
            delete lastMatchIds[`${userId}_${summonerName}`];
            
            if (Object.keys(trackedPlayers[userId]).length === 0) {
                delete trackedPlayers[userId];
            }

            saveData();
            await interaction.reply({ content: `✅ Stopped tracking: **${summonerName}**`, ephemeral: true });
        } else {
            await interaction.reply({ content: `❌ Not tracking: **${summonerName}**`, ephemeral: true });
        }
    }

    else if (interaction.commandName === 'list') {
        const players = Object.keys(trackedPlayers[userId] || {});
        
        if (players.length === 0) {
            await interaction.reply({ content: '📋 You are not tracking any players', ephemeral: true });
        } else {
            await interaction.reply({ content: `📋 Tracking: **${players.join(', ')}**`, ephemeral: true });
        }
    }

    else if (interaction.commandName === 'test') {
        await interaction.reply({ content: '✅ Bot is working!', ephemeral: true });
    }

    else if (interaction.commandName === 'recent') {
        await interaction.deferReply({ ephemeral: true });
        
        const summonerName = interaction.options.getString('summoner');
        const puuid = await getPUUID(summonerName);

        if (!puuid) {
            await interaction.editReply(`❌ Could not find player: ${summonerName}\nMake sure to use the format: **Name#TAG**`);
            return;
        }

        try {
            const matchIds = await getRecentMatches(puuid, 10);
            
            if (matchIds.length === 0) {
                await interaction.editReply('No recent matches found for this player.');
                return;
            }

            let wins = 0;
            let totalProcessed = 0;
            let matchEmbeds = [];
            let allButtons = [];

            for (let i = 0; i < Math.min(matchIds.length, 10); i++) {
                const matchId = matchIds[i];
                const matchDetails = await getMatchDetails(matchId);
                if (!matchDetails) continue;

                const participant = matchDetails.info.participants.find(p => p.puuid === puuid);
                if (!participant) continue;

                totalProcessed++;
                if (participant.win) wins++;

                const gameMode = getGameMode(matchDetails.info.queueId);
                const kda = participant.deaths === 0 ? 'Perfect' : ((participant.kills + participant.assists) / participant.deaths).toFixed(2);
                const duration = Math.floor(matchDetails.info.gameDuration / 60);
                
                const blueTeam = matchDetails.info.participants.filter(p => p.teamId === 100);
                const redTeam = matchDetails.info.participants.filter(p => p.teamId === 200);
                
                const blueChamps = blueTeam.map(p => p.championName).join(', ');
                const redChamps = redTeam.map(p => p.championName).join(', ');
                
                const matchEmbed = new EmbedBuilder()
                    .setColor(participant.win ? 0x00ff00 : 0xff0000)
                    .setTitle(`${participant.win ? '✅' : '❌'} Match ${i + 1} • ${participant.championName}`)
                    .setDescription(`**${gameMode}** • ${duration} minutes`)
                    .addFields([
                        { name: '⚔️ KDA', value: `${participant.kills}/${participant.deaths}/${participant.assists}\n(${kda} ratio)`, inline: true },
                        { name: '🏅 Performance', value: `CS: ${participant.totalMinionsKilled + participant.neutralMinionsKilled}\nDamage: ${(participant.totalDamageDealtToChampions / 1000).toFixed(1)}k`, inline: true },
                        { name: '📊 Stats', value: `Gold: ${(participant.goldEarned / 1000).toFixed(1)}k\nVision: ${participant.visionScore}`, inline: true },
                        { name: '🔵 Blue Team', value: blueChamps, inline: false },
                        { name: '🔴 Red Team', value: redChamps, inline: false }
                    ]);

                matchEmbeds.push(matchEmbed);
                
                // Add summoner name to button ID
                allButtons.push(
                    new ButtonBuilder()
                        .setCustomId(`d${i}_${matchId}_${encodeURIComponent(summonerName)}`)
                        .setLabel(`Game ${i + 1}`)
                        .setStyle(ButtonStyle.Secondary)
                );
            }

            const winrate = totalProcessed > 0 ? ((wins / totalProcessed) * 100).toFixed(1) : 0;

            const components = [];
            if (allButtons.length > 0) {
                for (let i = 0; i < allButtons.length; i += 5) {
                    const row = new ActionRowBuilder()
                        .addComponents(allButtons.slice(i, Math.min(i + 5, allButtons.length)));
                    components.push(row);
                    if (components.length >= 5) break;
                }
            }

            const replyData = { 
                content: `# ${summonerName}'s Recent Matches\n📊 **Performance Overview**\nLast **${totalProcessed}** games: **${winrate}%** winrate (**${wins}W** ${totalProcessed - wins}L)\n\n*Click buttons below for detailed match analysis*`,
                embeds: matchEmbeds
            };
            
            if (components.length > 0) {
                replyData.components = components;
            }
            
            await interaction.editReply(replyData);

        } catch (error) {
            console.error('Error fetching recent matches:', error);
            await interaction.editReply('❌ Error fetching match history. Please try again later.');
        }
    }
});

// Handle direct messages (optional - für Text-Commands)
client.on('messageCreate', async message => {
    // Ignoriere Bot-Nachrichten
    if (message.author.bot) return;
    
    // Nur in DMs reagieren
    if (message.channel.type !== 1) return; // 1 = DM channel type
    
    // Info-Nachricht
    if (message.content.toLowerCase() === 'help') {
        await message.reply(
            'Use these slash commands:\n' +
            '`/track <Name#TAG>` - Track a player (e.g. /track Thaisen#EUW)\n' +
            '`/untrack <Name#TAG>` - Stop tracking\n' +
            '`/list` - Show tracked players'
        );
    }
});

// Login
client.login(process.env.DISCORD_TOKEN);

// Error handling to prevent crashes
process.on('unhandledRejection', error => {
    console.error('Unhandled promise rejection:', error);
});

client.on('error', error => {
    console.error('Discord client error:', error);
});
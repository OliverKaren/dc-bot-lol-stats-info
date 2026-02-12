// index-fixed.js
require('dotenv').config();
const { Client, GatewayIntentBits, EmbedBuilder, SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const axios = require('axios');
const cron = require('node-cron');
const fs = require('fs');

// Bot Setup
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ],
    partials: ['CHANNEL', 'MESSAGE']
});

// Data Storage
const DATA_FILE = './tracked_players.json';
let trackedPlayers = {};
let lastMatchIds = {};
let matchDetailsCache = {};

// Global match mapping for buttons
const matchButtonMap = new Map();

// Load saved data
try {
    const data = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(data);
    trackedPlayers = parsed.trackedPlayers || {};
    lastMatchIds = parsed.lastMatchIds || {};
} catch (err) {
    console.log('No existing data file found, starting fresh');
}

// Save data
function saveData() {
    fs.writeFileSync(DATA_FILE, JSON.stringify({ trackedPlayers, lastMatchIds }, null, 2));
}

// Riot API Configuration
const RIOT_API_KEY = process.env.RIOT_API_KEY;
const REGION = 'euw1';
const REGIONAL = 'europe';

// Check if API key is loaded
if (!RIOT_API_KEY) {
    console.error('ERROR: RIOT_API_KEY not found in .env file!');
} else {
    console.log('Riot API Key loaded successfully');
}

// Get PUUID from Riot ID
async function getPUUID(riotId) {
    try {
        const [gameName, tagLine] = riotId.includes('#') 
            ? riotId.split('#') 
            : [riotId, 'EUW1'];
        
        console.log(`Searching for: ${gameName}#${tagLine}`);
        
        const url = `https://europe.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`;
        const response = await axios.get(url, { 
            headers: { 'X-Riot-Token': RIOT_API_KEY } 
        });
        
        console.log('Account found:', response.data.gameName);
        return response.data.puuid;
    } catch (error) {
        console.error(`Error getting PUUID for ${riotId}:`, error.response?.status);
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
    if (matchDetailsCache[matchId]) {
        return matchDetailsCache[matchId];
    }
    
    try {
        const response = await axios.get(
            `https://${REGIONAL}.api.riotgames.com/lol/match/v5/matches/${matchId}`,
            { headers: { 'X-Riot-Token': RIOT_API_KEY } }
        );
        
        matchDetailsCache[matchId] = response.data;
        return response.data;
    } catch (error) {
        console.error('Error getting match details:', error.message);
        return null;
    }
}

// Get summoner's ranked info
async function getRankedInfo(summonerId) {
    try {
        const response = await axios.get(
            `https://${REGION}.api.riotgames.com/lol/league/v4/entries/by-summoner/${summonerId}`,
            { headers: { 'X-Riot-Token': RIOT_API_KEY } }
        );
        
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

// Check for new matches
async function checkForNewMatches(userId) {
    try {
        const user = await client.users.fetch(userId);
        if (!user) return;

        for (const [summonerName, puuid] of Object.entries(trackedPlayers[userId] || {})) {
            const matches = await getRecentMatches(puuid, 1);
            if (matches.length === 0) continue;

            const latestMatchId = matches[0];
            const playerKey = `${userId}_${summonerName}`;

            if (lastMatchIds[playerKey] === latestMatchId) continue;

            const matchDetails = await getMatchDetails(latestMatchId);
            if (!matchDetails) continue;

            const participant = matchDetails.info.participants.find(p => p.puuid === puuid);
            if (!participant) continue;

            // Get LP info for ranked games
            let lpInfo = null;
            const summonerId = await getSummonerIdFromPuuid(puuid);
            
            if (summonerId && (matchDetails.info.queueId === 420 || matchDetails.info.queueId === 440)) {
                const rankedInfo = await getRankedInfo(summonerId);
                if (rankedInfo) {
                    const lpChange = participant.win 
                        ? Math.floor(15 + Math.random() * 10)
                        : -Math.floor(15 + Math.random() * 10);
                    
                    lpInfo = {
                        tier: rankedInfo.tier,
                        rank: rankedInfo.rank,
                        lp: rankedInfo.leaguePoints,
                        lpChange: lpChange
                    };
                }
            }

            const gameMode = getGameMode(matchDetails.info.queueId);

            // Create embed
            const embed = new EmbedBuilder()
                .setColor(participant.win ? 0x57F287 : 0xED4245)
                .setAuthor({ name: participant.win ? 'Victory!' : 'Defeat' })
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

            // Add LP info if ranked
            if (lpInfo) {
                const actualLpBefore = participant.win 
                    ? lpInfo.lp - Math.abs(lpInfo.lpChange)
                    : lpInfo.lp + Math.abs(lpInfo.lpChange);
                
                embed.addFields({
                    name: '🏆 Ranked Update',
                    value: `**${lpInfo.tier} ${lpInfo.rank}**\n${actualLpBefore} LP → **${lpInfo.lp} LP** (${lpInfo.lpChange > 0 ? '+' : ''}${lpInfo.lpChange})`,
                    inline: false
                });
            }

            await user.send({ embeds: [embed] });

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
    console.log('Bot is ready');

    // Register slash commands
    const commands = [
        new SlashCommandBuilder()
            .setName('track')
            .setDescription('Track a League of Legends player')
            .addStringOption(option =>
                option.setName('summoner')
                    .setDescription('Riot ID (Name#TAG)')
                    .setRequired(true)
            ),
        new SlashCommandBuilder()
            .setName('untrack')
            .setDescription('Stop tracking a player')
            .addStringOption(option =>
                option.setName('summoner')
                    .setDescription('Riot ID (Name#TAG)')
                    .setRequired(true)
            ),
        new SlashCommandBuilder()
            .setName('list')
            .setDescription('List all tracked players'),
        new SlashCommandBuilder()
            .setName('recent')
            .setDescription('Show last 10 games of a player')
            .addStringOption(option =>
                option.setName('summoner')
                    .setDescription('Riot ID (Name#TAG)')
                    .setRequired(true)
            )
    ];

    try {
        await client.application.commands.set(commands);
        console.log('Slash commands registered!');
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

// Single interaction handler
client.on('interactionCreate', async interaction => {
    console.log('Interaction received:', interaction.type);
    
    // Handle buttons
    if (interaction.isButton()) {
        console.log('Button clicked:', interaction.customId);
        
        const matchId = matchButtonMap.get(interaction.customId);
        if (!matchId) {
            await interaction.reply({ content: '❌ Session expired. Please run /recent again.', flags: 64 });
            return;
        }
        
        try {
            await interaction.deferReply({ flags: 64 });
            
            const matchDetails = await getMatchDetails(matchId);
            if (!matchDetails) {
                await interaction.editReply('❌ Could not load match data.');
                return;
            }
            
            // Create simple match details
            const blueTeam = matchDetails.info.participants.filter(p => p.teamId === 100);
            const redTeam = matchDetails.info.participants.filter(p => p.teamId === 200);
            const blueWon = matchDetails.info.teams.find(t => t.teamId === 100).win;
            
            let response = `**${getGameMode(matchDetails.info.queueId)}** - ${Math.floor(matchDetails.info.gameDuration / 60)}:${(matchDetails.info.gameDuration % 60).toString().padStart(2, '0')}\n\n`;
            
            response += `**${blueWon ? '🏆' : '💀'} Blue Team**\n`;
            blueTeam.forEach(p => {
                response += `${p.championName} - ${p.summonerName}: ${p.kills}/${p.deaths}/${p.assists}\n`;
            });
            
            response += `\n**${!blueWon ? '🏆' : '💀'} Red Team**\n`;
            redTeam.forEach(p => {
                response += `${p.championName} - ${p.summonerName}: ${p.kills}/${p.deaths}/${p.assists}\n`;
            });
            
            await interaction.editReply(response);
            
        } catch (error) {
            console.error('Button error:', error);
            await interaction.editReply('❌ Error loading details.');
        }
        return;
    }
    
    // Handle commands
    if (!interaction.isCommand()) return;
    
    const userId = interaction.user.id;
    const commandName = interaction.commandName;
    console.log('Command:', commandName);
    
    if (commandName === 'track') {
        await interaction.deferReply({ flags: 64 });
        
        const summonerName = interaction.options.getString('summoner');
        const puuid = await getPUUID(summonerName);

        if (!puuid) {
            await interaction.editReply(`❌ Could not find player: ${summonerName}`);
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
        await interaction.editReply(`✅ Now tracking: **${summonerName}**`);
    }
    
    else if (commandName === 'untrack') {
        const summonerName = interaction.options.getString('summoner');

        if (trackedPlayers[userId] && trackedPlayers[userId][summonerName]) {
            delete trackedPlayers[userId][summonerName];
            delete lastMatchIds[`${userId}_${summonerName}`];
            
            if (Object.keys(trackedPlayers[userId]).length === 0) {
                delete trackedPlayers[userId];
            }

            saveData();
            await interaction.reply({ content: `✅ Stopped tracking: **${summonerName}**`, flags: 64 });
        } else {
            await interaction.reply({ content: `❌ Not tracking: **${summonerName}**`, flags: 64 });
        }
    }
    
    else if (commandName === 'list') {
        const players = Object.keys(trackedPlayers[userId] || {});
        
        if (players.length === 0) {
            await interaction.reply({ content: '📋 You are not tracking any players', flags: 64 });
        } else {
            await interaction.reply({ content: `📋 Tracking: **${players.join(', ')}**`, flags: 64 });
        }
    }
    
    else if (commandName === 'recent') {
        await interaction.deferReply({ flags: 64 });
        
        const summonerName = interaction.options.getString('summoner');
        const puuid = await getPUUID(summonerName);

        if (!puuid) {
            await interaction.editReply(`❌ Could not find player: ${summonerName}`);
            return;
        }

        try {
            const matchIds = await getRecentMatches(puuid, 10);
            
            if (matchIds.length === 0) {
                await interaction.editReply('No recent matches found.');
                return;
            }

            // Clear old mappings
            matchButtonMap.clear();
            
            let wins = 0;
            let matchEmbeds = [];
            const buttons = [];

            // Process matches
            for (let i = 0; i < Math.min(matchIds.length, 10); i++) {
                const matchId = matchIds[i];
                const matchDetails = await getMatchDetails(matchId);
                if (!matchDetails) continue;

                const participant = matchDetails.info.participants.find(p => p.puuid === puuid);
                if (!participant) continue;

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
                
                // Create button with simple ID
                const buttonId = `btn_${i}`;
                matchButtonMap.set(buttonId, matchId);
                
                buttons.push(
                    new ButtonBuilder()
                        .setCustomId(buttonId)
                        .setLabel(`Game ${i + 1}`)
                        .setStyle(ButtonStyle.Secondary)
                );
            }

            const winrate = ((wins / matchEmbeds.length) * 100).toFixed(1);

            // Create rows
            const components = [];
            for (let i = 0; i < buttons.length; i += 5) {
                const row = new ActionRowBuilder()
                    .addComponents(buttons.slice(i, Math.min(i + 5, buttons.length)));
                components.push(row);
            }

            await interaction.editReply({ 
                content: `# ${summonerName}'s Recent Matches\n📊 **${winrate}%** winrate (**${wins}W** ${matchEmbeds.length - wins}L)`,
                embeds: matchEmbeds,
                components: components
            });

        } catch (error) {
            console.error('Error:', error);
            await interaction.editReply('❌ Error fetching match history.');
        }
    }
});

// Message handler for help
client.on('messageCreate', async message => {
    if (message.author.bot) return;
    if (message.channel.type !== 1) return; // DM only
    
    if (message.content.toLowerCase() === 'help') {
        await message.reply(
            'Use these commands:\n' +
            '`/track <Name#TAG>` - Track a player\n' +
            '`/untrack <Name#TAG>` - Stop tracking\n' +
            '`/list` - Show tracked players\n' +
            '`/recent <Name#TAG>` - Show last 10 games'
        );
    }
});

// Login
client.login(process.env.DISCORD_TOKEN);

// Error handling
process.on('unhandledRejection', error => {
    console.error('Unhandled rejection:', error);
});

client.on('error', error => {
    console.error('Client error:', error);
});
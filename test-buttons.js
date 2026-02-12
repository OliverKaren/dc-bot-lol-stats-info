require('dotenv').config();
const { Client, GatewayIntentBits, ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.DirectMessages
    ],
    partials: ['CHANNEL', 'MESSAGE']
});

client.once('ready', () => {
    console.log(`Logged in as ${client.user.tag}!`);
    console.log('Bot is ready for button testing');
});

// Test command - send a message with buttons
client.on('messageCreate', async message => {
    if (message.author.bot) return;
    
    if (message.content === '!test') {
        console.log('Test command received');
        
        const row = new ActionRowBuilder()
            .addComponents(
                new ButtonBuilder()
                    .setCustomId('button1')
                    .setLabel('Button 1')
                    .setStyle(ButtonStyle.Primary),
                new ButtonBuilder()
                    .setCustomId('button2')
                    .setLabel('Button 2')
                    .setStyle(ButtonStyle.Secondary)
            );
        
        const embed = new EmbedBuilder()
            .setTitle('Button Test')
            .setDescription('Click a button to test');
        
        await message.reply({ embeds: [embed], components: [row] });
        console.log('Test message with buttons sent');
    }
});

// Handle ALL interactions
client.on('interactionCreate', async interaction => {
    console.log('=== INTERACTION RECEIVED ===');
    console.log('Type:', interaction.type);
    console.log('Is Button:', interaction.isButton());
    
    if (interaction.isButton()) {
        console.log('Button ID:', interaction.customId);
        
        try {
            await interaction.reply({ 
                content: `You clicked: ${interaction.customId}`, 
                ephemeral: true 
            });
            console.log('Button response sent');
        } catch (error) {
            console.error('Error responding to button:', error);
        }
    }
});

// More detailed logging
client.on('debug', info => {
    if (info.includes('heartbeat') || info.includes('Heartbeat')) return;
    console.log('Debug:', info);
});

client.on('error', error => {
    console.error('Client error:', error);
});

process.on('unhandledRejection', error => {
    console.error('Unhandled rejection:', error);
});

client.login(process.env.DISCORD_TOKEN);
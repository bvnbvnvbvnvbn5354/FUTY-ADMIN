
require('dotenv').config();

const {
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    Client,
    EmbedBuilder,
    GatewayIntentBits,
    WebhookClient
} = require('discord.js');

const { WebSocketServer } = require('ws');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { timingSafeEqual } = require('crypto');

const config = {
    port: process.env.PORT || 25441,
    discordToken: process.env.DISCORD_TOKEN?.trim(),
    discordWebhookUrl: process.env.DISCORD_WEBHOOK_URL?.trim(),
    adminUsername: process.env.ADMIN_USERNAME,
    adminPassword: process.env.ADMIN_PASSWORD
};

// فحص إعدادات البيئة
console.log('========== CONFIG CHECK ==========');
console.log('DISCORD_TOKEN EXISTS:', Boolean(config.discordToken));
console.log('DISCORD_TOKEN LENGTH:', config.discordToken?.length || 0);
console.log('WEBHOOK EXISTS:', Boolean(config.discordWebhookUrl));
console.log('ADMIN USER EXISTS:', Boolean(config.adminUsername));
console.log('ADMIN PASSWORD EXISTS:', Boolean(config.adminPassword));
console.log('==================================');

if (!config.discordToken) {
    console.error('DISCORD_TOKEN غير موجود في Environment!');
    process.exit(1);
}

if (!config.adminUsername || !config.adminPassword) {
    console.error('ADMIN_USERNAME أو ADMIN_PASSWORD غير موجود!');
    process.exit(1);
}

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ]
});

let gameWebSocket = null;

const server = http.createServer((request, response) => {
    const requestPath = new URL(
        request.url,
        'http://localhost'
    ).pathname;

    if (requestPath === '/health' && request.method === 'GET') {
        response.writeHead(200, {
            'Content-Type': 'application/json'
        });

        response.end(JSON.stringify({
            status: 'ok'
        }));

        return;
    }

    if (!['/', '/admin', '/admin/status', '/admin/clearvehicles'].includes(requestPath)) {
        response.writeHead(404);
        response.end('Not Found');
        return;
    }

    const authorization = request.headers.authorization || '';
    const encodedCredentials = authorization.match(/^Basic\s+(.+)$/i);

    let suppliedUsername = '';
    let suppliedPassword = '';

    if (encodedCredentials) {
        try {
            const credentials = Buffer.from(
                encodedCredentials[1],
                'base64'
            ).toString('utf8');

            const separator = credentials.indexOf(':');

            if (separator !== -1) {
                suppliedUsername = credentials.slice(0, separator);
                suppliedPassword = credentials.slice(separator + 1);
            }
        } catch (error) {
            console.error('Authentication parsing failed.');
        }
    }

    const matches = (provided, expected) => {
        const providedBuffer = Buffer.from(provided);
        const expectedBuffer = Buffer.from(expected);

        return providedBuffer.length === expectedBuffer.length &&
            timingSafeEqual(providedBuffer, expectedBuffer);
    };

    if (
        !matches(suppliedUsername, config.adminUsername) ||
        !matches(suppliedPassword, config.adminPassword)
    ) {
        response.writeHead(401, {
            'WWW-Authenticate': 'Basic realm="SA-MP Admin", charset="UTF-8"',
            'Content-Type': 'text/plain; charset=utf-8'
        });

        response.end('تسجيل الدخول مطلوب.');
        return;
    }

    if (requestPath === '/admin/status' && request.method === 'GET') {
        response.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8'
        });

        response.end(JSON.stringify({
            gameConnected: Boolean(
                gameWebSocket &&
                gameWebSocket.readyState === 1
            ),
            botConnected: client.isReady()
        }));

        return;
    }

    if (requestPath === '/admin/clearvehicles' && request.method === 'POST') {
        const origin = request.headers.origin;

        if (origin) {
            try {
                if (new URL(origin).host !== request.headers.host) {
                    response.writeHead(403);
                    response.end('Forbidden');
                    return;
                }
            } catch {
                response.writeHead(403);
                response.end('Forbidden');
                return;
            }
        }

        if (!gameWebSocket || gameWebSocket.readyState !== 1) {
            response.writeHead(503, {
                'Content-Type': 'application/json; charset=utf-8'
            });

            response.end(JSON.stringify({
                error: 'خادم اللعبة غير متصل حالياً.'
            }));

            return;
        }

        gameWebSocket.send(JSON.stringify({
            action: 'clear_vehicles'
        }));

        response.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8'
        });

        response.end(JSON.stringify({
            message: 'تم إرسال أمر مسح المركبات.'
        }));

        return;
    }

    if (
        (requestPath === '/' || requestPath === '/admin') &&
        request.method === 'GET'
    ) {
        const htmlPath = path.join(__dirname, 'admin.html');

        if (!fs.existsSync(htmlPath)) {
            response.writeHead(500);
            response.end('admin.html not found');
            return;
        }

        response.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8'
        });

        response.end(fs.readFileSync(htmlPath));
        return;
    }

    response.writeHead(405, {
        'Allow': 'GET, POST'
    });

    response.end('Method Not Allowed');
});

// WebSocket Server
const wss = new WebSocketServer({
    server
});

wss.on('connection', (ws) => {
    console.log('اتصل سيرفر اللعبة SA-MP.');

    if (gameWebSocket && gameWebSocket.readyState === 1) {
        gameWebSocket.close();
    }

    gameWebSocket = ws;

    ws.on('close', () => {
        console.log('انقطع اتصال سيرفر اللعبة.');

        if (gameWebSocket === ws) {
            gameWebSocket = null;
        }
    });

    ws.on('error', (error) => {
        console.error('Game WebSocket error:', error.message);
    });
});

// تشغيل HTTP
server.listen(config.port, '0.0.0.0', () => {
    console.log(`السيرفر يعمل على المنفذ ${config.port}`);
});

// Discord Ready
client.once('ready', async () => {
    console.log(`بوت Discord يعمل باسم: ${client.user.tag}`);

    if (config.discordWebhookUrl) {
        try {
            const webhook = new WebhookClient({
                url: config.discordWebhookUrl
            });

            await webhook.send({
                content: 'تم تشغيل بوت SA-MP بنجاح!'
            });

            console.log('تم إرسال رسالة Webhook.');
            webhook.destroy();
        } catch (error) {
            console.error('Webhook error:', error.message);
        }
    }
});

// Discord Messages
client.on('messageCreate', async (message) => {
    if (message.author.bot) return;

    if (message.content === '!clearvehicles') {
        const embed = new EmbedBuilder()
            .setColor(0x2ecc71)
            .setTitle('إدارة المركبات')
            .setDescription(
                'اضغط على الزر أدناه لمسح جميع المركبات من اللعبة.'
            );

        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId('clearvehicles')
                .setLabel('مسح جميع المركبات')
                .setStyle(ButtonStyle.Danger)
        );

        await message.reply({
            embeds: [embed],
            components: [row]
        });
    }
});

// Button Interactions
client.on('interactionCreate', async (interaction) => {
    if (
        !interaction.isButton() ||
        interaction.customId !== 'clearvehicles'
    ) return;

    if (!gameWebSocket || gameWebSocket.readyState !== 1) {
        return interaction.reply({
            content: '⚠️ خادم اللعبة غير متصل حالياً!',
            ephemeral: true
        });
    }

    gameWebSocket.send(JSON.stringify({
        action: 'clear_vehicles'
    }));

    await interaction.reply({
        content: '🚀 تم إرسال أمر مسح المركبات إلى اللعبة!',
        ephemeral: true
    });
});

// Error Handling
client.on('error', (error) => {
    console.error('Discord Client Error:', error.message);
});

process.on('unhandledRejection', (error) => {
    console.error('Unhandled Rejection:', error);
});

// Discord Login
client.login(config.discordToken).catch((error) => {
    console.error('Discord Login Failed:', error.message);
    console.error('راجع DISCORD_TOKEN في Render Environment.');
    process.exit(1);
});

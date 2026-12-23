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

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ]
});

const port = process.env.PORT || 25441;
const server = http.createServer((request, response) => {
    const requestPath = new URL(request.url, 'http://localhost').pathname;

    if (requestPath === '/health' && request.method === 'GET') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ status: 'ok' }));
        return;
    }

    if (!['/', '/admin', '/admin/status', '/admin/clearvehicles'].includes(requestPath)) {
        response.writeHead(404);
        response.end('Not Found');
        return;
    }

    const username = process.env.ADMIN_USERNAME;
    const password = process.env.ADMIN_PASSWORD;
    if (!username || !password) {
        response.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Admin credentials are not configured.');
        return;
    }

    const authorization = request.headers.authorization || '';
    const encodedCredentials = authorization.match(/^Basic\s+(.+)$/i);
    let suppliedUsername = '';
    let suppliedPassword = '';
    if (encodedCredentials) {
        const credentials = Buffer.from(encodedCredentials[1], 'base64').toString('utf8');
        const separator = credentials.indexOf(':');
        if (separator !== -1) {
            suppliedUsername = credentials.slice(0, separator);
            suppliedPassword = credentials.slice(separator + 1);
        }
    }

    const matches = (provided, expected) => {
        const providedBuffer = Buffer.from(provided);
        const expectedBuffer = Buffer.from(expected);
        return providedBuffer.length === expectedBuffer.length &&
            timingSafeEqual(providedBuffer, expectedBuffer);
    };

    if (!matches(suppliedUsername, username) || !matches(suppliedPassword, password)) {
        response.writeHead(401, {
            'WWW-Authenticate': 'Basic realm="SA-MP Admin", charset="UTF-8"',
            'Content-Type': 'text/plain; charset=utf-8'
        });
        response.end('تسجيل الدخول مطلوب.');
        return;
    }

    if (requestPath === '/admin/status' && request.method === 'GET') {
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ gameConnected: Boolean(gameWebSocket && gameWebSocket.readyState === 1) }));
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
            response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
            response.end(JSON.stringify({ error: 'خادم اللعبة غير متصل حالياً.' }));
            return;
        }

        gameWebSocket.send(JSON.stringify({ action: 'clear_vehicles' }));
        response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        response.end(JSON.stringify({ message: 'تم إرسال أمر مسح المركبات.' }));
        return;
    }

    if ((requestPath === '/' || requestPath === '/admin') && request.method === 'GET') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(fs.readFileSync(path.join(__dirname, 'admin.html')));
        return;
    }

    response.writeHead(405, { 'Allow': 'GET, POST' });
    response.end('Method Not Allowed');
});

const wss = new WebSocketServer({ server });
server.listen(port, '0.0.0.0', () => {
    console.log(`🌐 السيرفر يستمع على المنفذ ${port}`);
});

let gameWebSocket = null;

wss.on('connection', (ws) => {
    console.log('✅ تم اتصال سيرفر اللعبة (SA-MP) بنجاح بالبوت!');
    gameWebSocket = ws;

    ws.on('close', () => {
        console.log('❌ انقطع اتصال سيرفر اللعبة!');
        if (gameWebSocket === ws) gameWebSocket = null;
    });
});

client.once('clientReady', async () => {
    console.log(`🤖 بوت ديسكورد يعمل الآن باسم: ${client.user.tag}`);

    try {
        if (process.env.DISCORD_WEBHOOK_URL) {
            const webhook = new WebhookClient({
                url: process.env.DISCORD_WEBHOOK_URL
            });
            await webhook.send({ content: 'اتصل بيا يا حبيك الزاب' });
            console.log('تم إرسال رسالة بدء التشغيل عبر الويب هوك.');
        }
    } catch (error) {
        console.error('تعذّر إرسال رسالة بدء التشغيل عبر الويب هوك:', error);
    }
});

client.on('messageCreate', async (message) => {
    if (message.author.bot) return;

    if (message.content === '!clearvehicles') {
        const embed = new EmbedBuilder()
            .setColor(0x2ecc71)
            .setTitle('إدارة المركبات')
            .setDescription('اضغط على الزر أدناه لمسح جميع المركبات من اللعبة.');
        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId('clearvehicles')
                .setLabel('!clearvehicles')
                .setStyle(ButtonStyle.Danger)
        );

        await message.reply({ embeds: [embed], components: [row] });
    }
});

client.on('interactionCreate', async (interaction) => {
    if (!interaction.isButton() || interaction.customId !== 'clearvehicles') return;

    if (!gameWebSocket) {
        return interaction.reply({
            content: '⚠️ خادم اللعبة غير متصل حالياً بالسيرفر!',
            ephemeral: true
        });
    }

    gameWebSocket.send(JSON.stringify({ action: 'clear_vehicles' }));
    await interaction.reply({
        content: '🚀 تم إرسال أمر مسح السيارات إلى اللعبة بنجاح!',
        ephemeral: true
    });
});

if (!process.env.DISCORD_TOKEN) {
    console.error('❌ متغير البيئة DISCORD_TOKEN غير موجود.');
    process.exit(1);
}

client.login(process.env.DISCORD_TOKEN);
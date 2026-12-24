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
const { randomBytes, timingSafeEqual } = require('crypto');

const config = {
    port: process.env.PORT || 25441,
    discordToken: process.env.DISCORD_TOKEN,
    discordWebhookUrl: process.env.DISCORD_WEBHOOK_URL,
    adminUsername: process.env.ADMIN_USERNAME,
    adminPassword: process.env.ADMIN_PASSWORD
};

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent
    ]
});

const SESSION_COOKIE = 'samp_admin_session';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const sessions = new Map();
let gameWebSocket = null;

const matches = (provided, expected) => {
    const providedBuffer = Buffer.from(provided);
    const expectedBuffer = Buffer.from(expected);
    return providedBuffer.length === expectedBuffer.length &&
        timingSafeEqual(providedBuffer, expectedBuffer);
};

const sendJson = (response, status, value, headers = {}) => {
    response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...headers
    });
    response.end(JSON.stringify(value));
};

const hasSameOrigin = (request) => {
    try {
        return new URL(request.headers.origin).host === request.headers.host;
    } catch {
        return false;
    }
};

const readJsonBody = (request) => new Promise((resolve, reject) => {
    let body = '';
    let tooLarge = false;
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
        if (body.length + chunk.length > 4096) {
            tooLarge = true;
            return;
        }
        if (!tooLarge) body += chunk;
    });
    request.on('end', () => {
        if (tooLarge) {
            reject(new Error('Request body is too large.'));
            return;
        }
        try {
            resolve(JSON.parse(body));
        } catch {
            reject(new Error('Invalid JSON request body.'));
        }
    });
    request.on('error', reject);
});

const getSessionToken = (request) => {
    const cookies = request.headers.cookie || '';
    const match = cookies.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([a-f0-9]{64})(?:;|$)`));
    return match ? match[1] : null;
};

const isAuthenticated = (request) => {
    const token = getSessionToken(request);
    if (!token) return false;

    const expiresAt = sessions.get(token);
    if (!expiresAt || expiresAt <= Date.now()) {
        sessions.delete(token);
        return false;
    }
    return true;
};

const getCookieOptions = (request) => {
    const forwardedProto = request.headers['x-forwarded-proto'];
    const isHttps = request.socket.encrypted ||
        (forwardedProto && forwardedProto.split(',')[0].trim() === 'https');
    return `Path=/; HttpOnly; SameSite=Strict${isHttps ? '; Secure' : ''}`;
};

const server = http.createServer(async (request, response) => {
    try {
        const requestPath = new URL(request.url, 'http://localhost').pathname;

       if (
    requestPath === '/health' &&
    (request.method === 'GET' || request.method === 'HEAD')
) {
    if (request.method === 'HEAD') {
        response.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store'
        });
        response.end();
    } else {
        sendJson(response, 200, { status: 'ok' });
    }
    return;
}

// دعم فحص UptimeRobot للصفحة الرئيسية
if (requestPath === '/' && request.method === 'HEAD') {
    response.writeHead(200, {
        'Cache-Control': 'no-store'
    });
    response.end();
    return;
}

        if (requestPath === '/logo.webp' && request.method === 'GET') {
            response.writeHead(200, {
                'Content-Type': 'image/webp',
                'Cache-Control': 'public, max-age=86400'
            });
            response.end(fs.readFileSync(path.join(__dirname, 'logo.webp')));
            return;
        }

        if (requestPath === '/' && request.method === 'GET') {
            if (isAuthenticated(request)) {
                response.writeHead(302, { Location: '/admin', 'Cache-Control': 'no-store' });
                response.end();
                return;
            }
            response.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'no-store'
            });
            response.end(fs.readFileSync(path.join(__dirname, 'login.html')));
            return;
        }

        if (requestPath === '/login' && request.method === 'POST') {
            if (!hasSameOrigin(request)) {
                sendJson(response, 403, { error: 'طلب غير مسموح.' });
                return;
            }
            if (!config.adminUsername || !config.adminPassword) {
                sendJson(response, 503, { error: 'بيانات دخول الإدارة غير مضبوطة.' });
                return;
            }

            const credentials = await readJsonBody(request);
            if (!credentials || typeof credentials.username !== 'string' ||
                typeof credentials.password !== 'string' ||
                !matches(credentials.username, config.adminUsername) ||
                !matches(credentials.password, config.adminPassword)) {
                sendJson(response, 401, { error: 'اسم المستخدم أو كلمة المرور غير صحيحة.' });
                return;
            }

            const token = randomBytes(32).toString('hex');
            sessions.set(token, Date.now() + SESSION_TTL_MS);
            sendJson(response, 200, { ok: true }, {
                'Set-Cookie': `${SESSION_COOKIE}=${token}; ${getCookieOptions(request)}; Max-Age=${SESSION_TTL_MS / 1000}`
            });
            return;
        }

        if (requestPath === '/admin' && request.method === 'GET') {
            if (!isAuthenticated(request)) {
                response.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' });
                response.end();
                return;
            }
            response.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'no-store'
            });
            response.end(fs.readFileSync(path.join(__dirname, 'admin.html')));
            return;
        }

        if (requestPath === '/admin/status' && request.method === 'GET') {
            if (!isAuthenticated(request)) {
                sendJson(response, 401, { error: 'انتهت الجلسة. سجّل الدخول مجددًا.' });
                return;
            }
            sendJson(response, 200, {
                gameConnected: Boolean(gameWebSocket && gameWebSocket.readyState === 1)
            });
            return;
        }

        if ((requestPath === '/admin/clearvehicles' || requestPath === '/logout') &&
            request.method === 'POST') {
            if (!hasSameOrigin(request)) {
                sendJson(response, 403, { error: 'طلب غير مسموح.' });
                return;
            }
            if (!isAuthenticated(request)) {
                sendJson(response, 401, { error: 'انتهت الجلسة. سجّل الدخول مجددًا.' });
                return;
            }

            if (requestPath === '/logout') {
                sessions.delete(getSessionToken(request));
                sendJson(response, 200, { ok: true }, {
                    'Set-Cookie': `${SESSION_COOKIE}=; ${getCookieOptions(request)}; Max-Age=0`
                });
                return;
            }

            if (!gameWebSocket || gameWebSocket.readyState !== 1) {
                sendJson(response, 503, { error: 'خادم اللعبة غير متصل حالياً.' });
                return;
            }

            gameWebSocket.send(JSON.stringify({ action: 'clear_vehicles' }));
            sendJson(response, 200, { message: 'تم إرسال أمر مسح المركبات.' });
            return;
        }

        response.writeHead(404);
        response.end('Not Found');
    } catch (error) {
        console.error('تعذّر معالجة طلب HTTP:', error);
        if (!response.headersSent) {
            sendJson(response, 500, { error: 'حدث خطأ داخلي.' });
        } else {
            response.end();
        }
    }
});

const wss = new WebSocketServer({ server });
server.listen(config.port, '0.0.0.0', () => {
    console.log(`🌐 السيرفر يستمع على المنفذ ${config.port}`);
});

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
        if (config.discordWebhookUrl) {
            await new Promise(resolve => setTimeout(resolve, 3000));
            const webhook = new WebhookClient({
                url: config.discordWebhookUrl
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

if (!config.discordToken) {
    console.error('❌ متغير البيئة DISCORD_TOKEN غير موجود.');
    process.exit(1);
}

client.login(config.discordToken);

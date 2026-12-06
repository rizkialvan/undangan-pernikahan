import express from 'express';
import { config } from './config.js';
import { query } from './db.js';
import { getSession, normalizePhone, toJid } from './wa.js';
import { startWorker, sendNow } from './queue.js';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));

/**
 * Gateway hanya dipanggil dari container API (network internal Docker).
 * Token wajib — jangan pernah publish port ini ke publik.
 */
app.use((req, res, next) => {
    if (req.path === '/health') {
        return next();
    }

    const token = req.get('x-wa-token') ?? '';

    if (!config.token || token !== config.token) {
        return res.status(401).json({ ok: false, error: 'unauthorized' });
    }

    return next();
});

const userIdOf = (req) => {
    const id = Number(req.params.userId ?? 0);

    if (!Number.isInteger(id) || id <= 0) {
        return null;
    }

    return id;
};

/**
 * Satu user bisa punya beberapa nomor (mis. pria & wanita).
 * Nama sesi dibatasi karakter aman karena dipakai sebagai nama folder auth.
 */
const sessionRefOf = (req) => {
    const userId = userIdOf(req);
    const name = String(req.params.name ?? 'default').toLowerCase();

    if (!userId || !/^[a-z0-9_-]{1,20}$/.test(name)) {
        return null;
    }

    return { userId, name };
};

const prepare = (ref) => {
    const session = getSession(ref.userId, ref.name);
    startWorker(session);

    return session;
};

const badRef = (res) => res.status(400).json({ ok: false, error: 'user id / nama sesi tidak valid' });

app.get('/health', async (_req, res) => {
    let db = 'ok';

    try {
        await query('select 1');
    } catch {
        db = 'error';
    }

    res.json({ ok: db === 'ok', db, uptime: Math.round(process.uptime()) });
});

const STATUS_PATHS = ['/session/:userId/status', '/session/:userId/:name/status'];
const QR_PATHS = ['/session/:userId/qr', '/session/:userId/:name/qr'];
const START_PATHS = ['/session/:userId/start', '/session/:userId/:name/start'];
const LOGOUT_PATHS = ['/session/:userId/logout', '/session/:userId/:name/logout'];
const TEST_SEND_PATHS = ['/session/:userId/test-send', '/session/:userId/:name/test-send'];
const SEND_NOW_PATHS = ['/session/:userId/send-now', '/session/:userId/:name/send-now'];

app.get(STATUS_PATHS, async (req, res) => {
    const ref = sessionRefOf(req);

    if (!ref) {
        return badRef(res);
    }

    const session = prepare(ref);

    res.json({
        ok: true,
        name: session.name,
        status: session.status,
        phone: session.phone,
        has_qr: Boolean(session.qr),
        last_error: session.lastError,
    });
});

app.get(QR_PATHS, async (req, res) => {
    const ref = sessionRefOf(req);

    if (!ref) {
        return badRef(res);
    }

    const session = prepare(ref);

    if (session.status !== 'connected' && !session.qr && session.hasAuth()) {
        await session.start();
    }

    res.json({
        ok: true,
        name: session.name,
        status: session.status,
        phone: session.phone,
        qr: await session.qrPng(),
        qr_raw: session.qr,
    });
});

app.post(START_PATHS, async (req, res) => {
    const ref = sessionRefOf(req);

    if (!ref) {
        return badRef(res);
    }

    const session = prepare(ref);
    const status = await session.start({ force: true });

    res.json({ ok: true, name: session.name, status, phone: session.phone });
});

app.post(LOGOUT_PATHS, async (req, res) => {
    const ref = sessionRefOf(req);

    if (!ref) {
        return badRef(res);
    }

    const session = prepare(ref);
    await session.logout();

    res.json({ ok: true, name: session.name, status: session.status });
});

/**
 * Test kirim langsung (tanpa antrean) — dipakai untuk verifikasi koneksi.
 */
app.post(TEST_SEND_PATHS, async (req, res) => {
    const ref = sessionRefOf(req);
    const to = String(req.body?.to ?? '');
    const text = String(req.body?.text ?? '').slice(0, 4000);

    if (!ref) {
        return badRef(res);
    }

    if (!normalizePhone(to) || !text) {
        return res.status(400).json({ ok: false, error: 'nomor/teks kosong' });
    }

    const session = prepare(ref);

    try {
        const id = await session.sendText(toJid(to), text);
        res.json({ ok: true, wa_id: id });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

/**
 * Kirim satu pesan SEKARANG (tanpa menunggu antrean) — dipakai tombol kirim
 * per tamu. Body: { id: <wa_messages.id> }.
 */
app.post(SEND_NOW_PATHS, async (req, res) => {
    const ref = sessionRefOf(req);
    const id = Number(req.body?.id ?? 0);

    if (!ref) {
        return badRef(res);
    }

    if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ ok: false, error: 'id pesan tidak valid' });
    }

    const session = prepare(ref);
    const result = await sendNow(session, ref.userId, id);

    return res.status(result.ok ? 200 : (result.code ?? 500)).json(result);
});

const boot = async () => {
    // Hidupkan kembali sesi yang punya kredensial tersimpan.
    try {
        // Ambil SEMUA pasangan (user, nomor) yang terdaftar, lalu hidupkan yang
        // masih punya creds.json. Filter status lama membuat sesi tidak pernah
        // pulih setelah restart biasa (saat stop, status tersimpan 'disconnected').
        const rows = await query(
            `select distinct user_id, name from wa_sessions
             where name is not null and name <> ''
             order by user_id, name`,
        );

        for (const row of rows.rows) {
            const session = prepare({ userId: row.user_id, name: row.name });

            if (session.hasAuth()) {
                await session.start();
            }
        }
    } catch (err) {
        console.error('[boot] gagal memulihkan sesi', err.message);
    }

    app.listen(config.port, '0.0.0.0', () => {
        console.log(`[wa-gateway] listening on :${config.port}`);
    });
};

boot();
/**
 * Reveal on scroll — pengganti AOS.
 *
 * Kenapa tidak pakai AOS lagi: AOS 2.3.4 (2020) tidak dirawat dan dulu dimuat
 * dari CDN jsDelivr saat runtime, sehingga animasi bisa gagal total saat CDN
 * lambat/diblokir. Engine ini tanpa dependensi dan fail-open: elemen hanya
 * disembunyikan setelah kelas .rv dipasang oleh JS, jadi kalau JS gagal,
 * konten tetap terlihat.
 *
 * Kenapa scroll + requestAnimationFrame, bukan IntersectionObserver:
 * elemen ber-clip-path (preset mask) dilaporkan `intersectionRatio 0` oleh
 * Chrome walau sudah memenuhi layar, sehingga animasinya tidak pernah jalan.
 * Perhitungan manual dari boundingClientRect tidak punya masalah itu dan
 * sekaligus bisa memutar ulang animasi saat elemen keluar-masuk layar.
 *
 * Konfigurasi dibaca dari <html> (dipasang appearance.js):
 * - data-reveal          : preset default semua elemen
 * - data-reveal-variety  : "auto" = tiap section dapat efek berbeda (bergiliran),
 *                          "uniform" = semua section memakai efek yang sama
 * - data-reveal-sections : peta { idSection: preset } dari CMS (menang atas auto)
 * - data-reveal-repeat   : "1" = animasi diputar ulang tiap kali elemen
 *                          masuk layar lagi (scroll naik lalu turun)
 */

const MAP = {
    'fade-up': 'fade-up',
    'fade-down': 'fade-down',
    'fade-right': 'slide-right',
    'fade-left': 'slide-left',
    'fade': 'fade',
    'zoom-in': 'zoom',
    'zoom-out': 'zoom-out',
    'flip-up': 'flip',
    'flip-down': 'flip',
    'slide-up': 'fade-up',
    'slide-down': 'fade-down'
};

const PRESETS = [
    'fade',
    'fade-up',
    'fade-down',
    'rise',
    'zoom',
    'zoom-out',
    'blur',
    'mask',
    'mask-left',
    'mask-right',
    'slide-left',
    'slide-right',
    'flip',
    'rotate'
];

/** Urutan untuk mode "beragam otomatis" — satu efek per section, bergiliran. */
const AUTO = ['fade-up', 'mask', 'slide-right', 'zoom', 'blur', 'fade', 'slide-left', 'zoom-out', 'rise', 'rotate'];

let started = false;
let held = false;
let items = [];
let repeat = true;
let ticking = false;

const presetFor = (el, sectionPreset, fallback) => {
    const explicit = el.getAttribute('data-reveal-item');
    if (explicit && explicit !== 'auto') {
        return PRESETS.includes(explicit) ? explicit : fallback;
    }

    if (sectionPreset) {
        return sectionPreset;
    }

    const aos = el.getAttribute('data-aos');
    if (aos) {
        return MAP[aos] ?? fallback;
    }

    return fallback;
};

const readSections = () => {
    const raw = document.documentElement.getAttribute('data-reveal-sections');

    if (!raw) {
        return {};
    }

    try {
        const parsed = JSON.parse(decodeURIComponent(raw));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (err) {
        return {};
    }
};

const listSections = () => {
    const all = Array.from(document.querySelectorAll('main section'));

    return all.filter((sec, i) => all.indexOf(sec) === i && !sec.closest('[data-reveal-skip]'));
};

/** Target animasi milik satu section: elemen ber-atribut, atau blok utamanya. */
const targetsOf = (sec) => {
    const tagged = Array.from(sec.querySelectorAll('[data-aos], [data-reveal-item]'));

    if (tagged.length > 0) {
        return tagged;
    }

    const block = Array.from(sec.children).find(
        (child) => !['IMG', 'SVG', 'SCRIPT', 'STYLE', 'NOSCRIPT'].includes(child.tagName)
    );

    return block ? [block] : [];
};

/**
 * Rasio tampak dihitung dari boundingClientRect. Tidak terpengaruh clip-path
 * (preset mask) maupun transform milik elemen itu sendiri.
 */
const visibleRatio = (rect) => {
    if (!rect.height) {
        return 0;
    }

    const vh = window.innerHeight || 1;
    const visible = Math.min(rect.bottom, vh) - Math.max(rect.top, 0);

    return Math.max(0, Math.min(1, visible / rect.height));
};

const revealNow = (el) => {
    if (held || el.classList.contains('is-revealed')) {
        return;
    }

    el.dataset.rvShownAt = String(Date.now());
    el.classList.add('is-revealed');
};

const resetEl = (el) => {
    if (held || !el.classList.contains('is-revealed')) {
        return;
    }

    // Jangan lepas kelas saat transisi baru berjalan — mencegah kedip saat
    // tamu scroll sangat cepat naik-turun.
    const shownAt = Number(el.dataset.rvShownAt ?? 0);
    if (Date.now() - shownAt < 450) {
        return;
    }

    el.classList.remove('is-revealed');
};

/** Satu putaran evaluasi: baca semua posisi dulu, baru tulis kelas. */
const pass = () => {
    ticking = false;

    const vh = window.innerHeight || 1;
    const toShow = [];
    const toReset = [];

    items.forEach((el) => {
        const rect = el.getBoundingClientRect();
        const visible = visibleRatio(rect);

        if (visible <= 0) {
            if (repeat) {
                toReset.push(el);
            }
            return;
        }

        if (visible >= 0.12 || rect.height > vh * 1.1) {
            toShow.push(el);
        }
    });

    toShow.forEach(revealNow);
    toReset.forEach(resetEl);
};

const onScroll = () => {
    if (ticking) {
        return;
    }

    ticking = true;
    requestAnimationFrame(pass);
};

const listen = () => {
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
};

const unlisten = () => {
    window.removeEventListener('scroll', onScroll, { passive: true });
    window.removeEventListener('resize', onScroll, { passive: true });
};

/**
 * Lepas penahan awal: elemen yang sudah ada di layar saat undangan dibuka
 * langsung dianimasikan. Dipanggil setelah cover selesai terbuka.
 */
export const release = () => {
    if (!held) {
        return;
    }

    held = false;
    requestAnimationFrame(pass);
};

/**
 * @param {{force?: string}} [options] paksa preset tertentu (dipakai preview CMS)
 */
export const init = (options = {}) => {
    if (started) {
        return;
    }

    const root = document.documentElement;
    const fallback = options.force ?? root.getAttribute('data-reveal') ?? 'fade-up';

    if (fallback === 'none') {
        Array.from(document.querySelectorAll('[data-aos], [data-reveal-item]')).forEach((el) => {
            el.classList.add('is-revealed');
        });
        started = true;
        return;
    }

    const variety = root.getAttribute('data-reveal-variety') === 'auto' ? 'auto' : 'uniform';
    repeat = root.getAttribute('data-reveal-repeat') !== '0';
    const manual = readSections();
    const sections = listSections();

    const stagger = Math.min(300, Math.max(0, parseInt(getComputedStyle(root).getPropertyValue('--cms-stagger'), 10) || 0));
    const seen = new Map();
    const queue = [];
    const claimed = new Set();

    sections.forEach((sec, secIndex) => {
        const key = sec.id ?? '';
        const manualPreset = key && PRESETS.includes(manual[key]) ? manual[key] : '';
        const sectionPreset = manualPreset || (variety === 'auto' ? AUTO[secIndex % AUTO.length] : '');

        targetsOf(sec).forEach((el) => {
            if (claimed.has(el)) {
                return;
            }

            claimed.add(el);
            queue.push({ el, preset: presetFor(el, sectionPreset, fallback) });
        });
    });

    // Elemen ber-atribut di luar <section> (mis. baris di dalam cover).
    Array.from(document.querySelectorAll('[data-aos], [data-reveal-item]')).forEach((el) => {
        if (claimed.has(el)) {
            return;
        }

        claimed.add(el);
        queue.push({ el, preset: presetFor(el, '', fallback) });
    });

    if (queue.length === 0) {
        started = true;
        return;
    }

    queue.forEach(({ el, preset }) => {
        const parent = el.parentElement ?? document.body;
        const index = seen.get(parent) ?? 0;

        el.classList.add('rv', `rv-${preset}`);
        el.style.setProperty('--rv-delay', `${Math.min(300, index * stagger)}ms`);

        const custom = parseInt(el.getAttribute('data-aos-duration'), 10);
        if (Number.isFinite(custom)) {
            el.style.setProperty('--cms-motion-ms', `${Math.min(2500, Math.max(150, custom))}ms`);
        }

        seen.set(parent, Math.min(index + 1, 12));
    });

    items = queue.map((item) => item.el);

    // Isi undangan masih tertahan di balik cover (#root.opacity-0): jangan
    // putar animasi di belakang layar, tunggu release() setelah cover dibuka.
    held = Boolean(document.getElementById('root')?.classList.contains('opacity-0'));

    listen();

    // Kalau cover sudah tidak menutup (mis. kunjungan ulang), langsung nilai.
    if (!held) {
        requestAnimationFrame(pass);
    }

    started = true;
};

/** Untuk konten yang dirender ulang (mis. preview CMS). */
export const refresh = () => {
    unlisten();
    started = false;
    held = false;
    items = [];
    init();
};

export const reveal = { init, refresh, release };
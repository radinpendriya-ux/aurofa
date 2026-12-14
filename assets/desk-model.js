export const stages = ['New', 'Interested', 'Customer', 'Closed'];
export const channels = ['TikTok', 'WhatsApp', 'Messenger', 'Instagram', 'Threads', 'YouTube', 'Facebook'];
export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta' }).format(new Date());
export function overdue(c) {
    return !!c.due && c.due <= today() && c.stage !== 'Closed';
}
const terms = (s) =>
    new Set(
        s
            .toLowerCase()
            .match(/[\p{L}\p{N}]+/gu)
            ?.filter((w) => w.length > 2 && !['ada', 'apa', 'yang', 'kak', 'dan', 'bisa', 'the', 'how'].includes(w)) ||
            [],
    );
// Local FAQ retrieval. Ties and uncertain requests stay with a person.
export function suggest(text, faq, human = false) {
    if (
        human ||
        /refund|admin|operator|manusia|komplain|rekening|password|otp|human|batal|complaint|tidak|jangan|\d{5}/i.test(
            text,
        )
    )
        return '';
    const input = terms(text);
    const matches = faq
        .map((f) => {
            const words = terms(f.question);
            const common = [...words].filter((w) => input.has(w)).length;
            return { score: common / Math.sqrt((words.size || 1) * (input.size || 1)), answer: f.answer };
        })
        .sort((a, b) => b.score - a.score);
    return matches[0]?.score >= 0.6 && matches[0].score - (matches[1]?.score || 0) > 0.12 ? matches[0].answer : '';
}
export function receiveDemo(rows, event, faq, auto, human) {
    if (!['comment', 'dm'].includes(event.type) || !event.text?.trim() || !event.id || !event.thread)
        throw Error('Invalid sample');
    const row = rows.find(
        (r) => r.channel === 'TikTok' && r.id === event.thread && r.public === (event.type === 'comment'),
    );
    if (!row || rows.some((r) => r.messages.some((m) => m.id === event.id))) return false;
    row.messages.push({ id: event.id, text: event.text, at: new Date().toISOString() });
    const answer = auto && !row.public && suggest(event.text, faq, human);
    if (answer) row.messages.push({ mine: true, text: answer, at: new Date().toISOString(), from: 'Simulation' });
    return true;
}
export function pilot() {
    const faq = [
        { question: 'Kurma ajwa tersedia', answer: 'Untuk contoh ini, kurma Ajwa tersedia dalam kemasan 500 g.' },
        { question: 'Jadwal pengiriman', answer: 'Dalam simulasi ini, pesanan dikirim setiap Senin dan Kamis.' },
    ];
    const rows = channels.map((channel, i) => ({
        channel,
        id: String(i),
        name: ['Dina', 'Ari', 'Mira', 'Yani', 'Bima', 'Nina', 'Rio'][i],
        public: i > 2,
        messages: [
            {
                text: [
                    'Kurma ajwa tersedia?',
                    'Jadwal pengiriman?',
                    'Mau bicara dengan admin',
                    'Ada paket hadiah?',
                    'Bagaimana cara pesan?',
                    'Terima kasih tutorialnya',
                    'Bisa kirim ke Bogor?',
                ][i],
                at: new Date(Date.now() - 60000 * (i + 1)).toISOString(),
            },
        ],
    }));
    rows.push({
        ...rows[0],
        name: 'Rika',
        id: '7',
        public: true,
        messages: [{ text: 'Ada pilihan ukuran lain?', at: new Date().toISOString() }],
    });
    return { faq, contacts: [], rows, role: 'admin', events: [] };
}
const bytes = (s) => new TextEncoder().encode(s);
async function derive(pass, salt) {
    if (pass.length < 14) throw Error('Use at least 14 characters.');
    const seed = await crypto.subtle.importKey('raw', bytes(pass), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
        seed,
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
    );
}
export async function backup(data, pass) {
    const salt = crypto.getRandomValues(new Uint8Array(16)),
        iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv },
        await derive(pass, salt),
        bytes(JSON.stringify(data)),
    );
    return new Blob(['AD01', salt, iv, encrypted]);
}
export async function restore(file, pass, scope) {
    if (file.size > 2000000) throw Error('File too large');
    const b = new Uint8Array(await file.arrayBuffer());
    if (new TextDecoder().decode(b.slice(0, 4)) !== 'AD01') throw Error('Unknown format');
    const raw = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: b.slice(20, 32) },
        await derive(pass, b.slice(4, 20)),
        b.slice(32),
    );
    const data = JSON.parse(new TextDecoder().decode(raw));
    if (data.scope !== scope) throw Error('Different workspace');
    return data;
}

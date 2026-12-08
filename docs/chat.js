import { supabaseUrl, supabasePublishableKey } from './config.js';

const $ = id => document.getElementById(id);
const pageSize = 30;
const fields = 'id,sender_id,body,has_photo,created_at';
let db;
let account;
let conversation;
let registering = false;
let accountVersion = 0;
let peopleVersion = 0;

function status(id, message) {
    $(id).textContent = message;
    $(id).hidden = !message;
}

function setRegistering(enabled) {
    registering = enabled;
    $('auth-title').textContent = enabled ? 'Тіркелу' : 'Чатқа кіру';
    $('auth-submit').textContent = enabled ? 'Тіркелу' : 'Кіру';
    $('auth-toggle').textContent = enabled ? 'Кіру бетіне оралу' : 'Тіркелу';
    $('name-field').hidden = !enabled;
    $('display-name').disabled = !enabled;
    $('display-name').required = enabled;
    $('password').autocomplete = enabled ? 'new-password' : 'current-password';
}

async function showAccount(next) {
    if (account !== undefined && account?.id === next?.id) return;
    const version = ++accountVersion;
    account = next;
    conversation = null;
    delete $('chat-status').dataset.sendError;
    $('people').replaceChildren();
    $('messages').replaceChildren();
    $('own-name').textContent = '';
    $('composer').reset();
    $('send').disabled = false;
    $('older').disabled = false;
    $('empty').hidden = false;
    for (const id of ['composer', 'conversation-header', 'messages', 'chat-status', 'older']) {
        $(id).hidden = true;
    }
    $('auth').hidden = Boolean(next);
    $('chat').hidden = !next;
    if (!next) return;

    const displayName = String(next.user_metadata?.display_name || '').trim().slice(0, 80) || 'Қатысушы';
    $('own-name').textContent = displayName;
    const result = await db.from('math_chat_profiles').upsert(
        { id: next.id, display_name: displayName },
        { onConflict: 'id', ignoreDuplicates: true }
    );
    if (version !== accountVersion) return;
    if (result.error) {
        status('chat-status', 'Профиль жүктелмеді. Чат дерекқорының баптауларын тексеріңіз.');
        return;
    }
    await refreshPeople(next);
}

async function refreshPeople(user) {
    const version = ++peopleVersion;
    const { data, error } = await db.from('math_chat_profiles')
        .select('id,display_name').neq('id', user.id).order('display_name').order('id');
    if (account !== user || version !== peopleVersion) return;
    if (error) {
        if (!$('people').hasChildNodes()) $('people').textContent = 'Тізім жүктелмеді.';
        return;
    }
    const signature = JSON.stringify(data);
    if ($('people').dataset.signature === signature && $('people').hasChildNodes()) return;
    $('people').dataset.signature = signature;
    const buttons = data.map(person => {
        const button = document.createElement('button');
        button.className = 'person';
        button.dataset.peer = person.id;
        button.textContent = person.display_name;
        button.onclick = () => openChat(person, button);
        if (conversation?.peer.id === person.id) button.setAttribute('aria-current', 'true');
        return button;
    });
    $('people').replaceChildren(...(buttons.length ? buttons : ['Басқа қатысушылар осы тізімде көрінеді.']));
}

function openChat(peer, button) {
    if (conversation?.peer.id === peer.id || $('send').disabled) return;
    $('people').querySelector('[aria-current]')?.removeAttribute('aria-current');
    button.setAttribute('aria-current', 'true');
    conversation = { peer, user: account.id, first: null, last: null, busy: false };
    delete $('chat-status').dataset.sendError;
    $('peer-name').textContent = peer.display_name;
    $('empty').hidden = true;
    $('older').hidden = true;
    $('composer').reset();
    $('messages').replaceChildren();
    for (const id of ['composer', 'conversation-header', 'messages']) $(id).hidden = false;
    status('chat-status', 'Хаттар жүктеліп жатыр…');
    void refreshMessages(conversation);
}

function messagesFor(chat) {
    return db.from('math_chat_messages').select(fields).or(
        'and(sender_id.eq.' + chat.user + ',recipient_id.eq.' + chat.peer.id + '),' +
        'and(sender_id.eq.' + chat.peer.id + ',recipient_id.eq.' + chat.user + ')'
    );
}

function makeMessage(row, chat) {
    const bubble = document.createElement('article');
    bubble.className = row.sender_id === chat.user ? 'bubble own' : 'bubble';
    if (row.body) {
        const body = document.createElement('div');
        body.textContent = row.body;
        bubble.append(body);
    }
    if (row.has_photo) {
        const button = document.createElement('button');
        button.className = 'secondary photo-load';
        button.textContent = 'Фотоны ашу';
        button.onclick = async () => {
            button.disabled = true;
            const { data, error } = await db.from('math_chat_messages').select('photo').eq('id', row.id).single();
            if (error || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(data?.photo || '')) {
                button.textContent = 'Қайта жүктеу';
                button.disabled = false;
                return;
            }
            const photo = document.createElement('img');
            photo.alt = 'Чатқа тіркелген фото';
            photo.src = data.photo;
            button.replaceWith(photo);
        };
        bubble.append(button);
    }
    const time = document.createElement('time');
    time.dateTime = row.created_at;
    time.textContent = new Date(row.created_at).toLocaleString('kk-KZ', { dateStyle: 'short', timeStyle: 'short' });
    bubble.append(time);
    return bubble;
}

function renderRows(rows, chat, prepend = false) {
    const list = $('messages');
    const height = list.scrollHeight;
    const nearBottom = height - list.clientHeight - list.scrollTop < 80;
    const nodes = rows.map(row => makeMessage(row, chat));
    if (prepend) {
        list.prepend(...nodes);
        list.scrollTop += list.scrollHeight - height;
    } else {
        list.append(...nodes);
        if (nearBottom) list.scrollTop = list.scrollHeight;
    }
    if (nodes.length) {
        window.MathJax?.startup?.promise?.then(() => {
            const active = nodes.filter(node => node.isConnected);
            if (active.length) return window.MathJax.typesetPromise(active);
        }).catch(() => {});
    }
}

async function refreshMessages(chat, older = false) {
    if (!chat || chat.busy) return;
    chat.busy = true;
    const initial = chat.last === null;
    let query = messagesFor(chat);
    if (older) query = query.lt('id', chat.first);
    if (!initial && !older) query = query.gt('id', chat.last);
    const descending = older || initial;
    try {
        const { data, error } = await query.order('id', { ascending: !descending }).limit(pageSize);
        if (chat !== conversation) return;
        if (error) {
            status('chat-status', 'Хаттарды жүктеу мүмкін болмады.');
            return;
        }
        if (!$('chat-status').dataset.sendError) {
            status('chat-status', data.length || chat.last !== null ? '' : 'Бұл чатта әзірге хабарлама жоқ.');
        }
        if (descending) {
            data.reverse();
            $('older').hidden = data.length < pageSize;
        }
        if (!data.length) return;
        if (descending) chat.first = data[0].id;
        if (!older) chat.last = data[data.length - 1].id;
        renderRows(data, chat, older);
    } finally {
        chat.busy = false;
    }
}

async function encodePhoto(file) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
        throw new Error('Көлемі 10 МБ-тан аспайтын JPG, PNG немесе WebP файлын таңдаңыз.');
    }
    const source = URL.createObjectURL(file);
    try {
        const image = new Image();
        image.src = source;
        await image.decode();
        const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext('2d');
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        for (const quality of [.88, .74, .6, .46, .32]) {
            const encoded = canvas.toDataURL('image/jpeg', quality);
            if (encoded.length <= 450000) return encoded;
        }
        throw new Error('Фото тым үлкен. Өлшемі кішірек файлды таңдаңыз.');
    } finally {
        URL.revokeObjectURL(source);
    }
}

$('composer').onsubmit = async event => {
    event.preventDefault();
    const chat = conversation;
    const body = $('message').value.trim();
    const file = $('photo').files[0];
    if (!chat || $('send').disabled) return;
    if (!body && !file) {
        status('chat-status', 'Мәтін жазыңыз немесе фото тіркеңіз.');
        return;
    }
    $('send').disabled = true;
    $('message').readOnly = true;
    $('photo').disabled = true;
    delete $('chat-status').dataset.sendError;
    status('chat-status', '');
    try {
        const photo = file ? await encodePhoto(file) : null;
        if (chat !== conversation) return;
        const { error } = await db.from('math_chat_messages').insert({
            sender_id: chat.user, recipient_id: chat.peer.id, body, photo
        });
        if (chat !== conversation) return;
        if (error) throw new Error('Хабарлама жіберілмеді. Қайталап көріңіз.');
        $('composer').reset();
        $('messages').scrollTop = $('messages').scrollHeight;
        await refreshMessages(chat);
    } catch (error) {
        if (chat !== conversation) return;
        $('chat-status').dataset.sendError = 'true';
        status('chat-status', error instanceof DOMException ? 'Фото ашылмады. Басқа файлды таңдаңыз.' : error.message);
    } finally {
        $('send').disabled = false;
        $('message').readOnly = false;
        $('photo').disabled = false;
    }
};

$('older').onclick = async () => {
    $('older').disabled = true;
    try { await refreshMessages(conversation, true); }
    finally { $('older').disabled = false; }
};

$('auth-toggle').onclick = () => {
    setRegistering(!registering);
    status('auth-status', '');
};

$('auth-form').onsubmit = async event => {
    event.preventDefault();
    if (!db || $('auth-submit').disabled) return;
    const email = $('email').value.trim();
    const password = $('password').value;
    const displayName = $('display-name').value.trim();
    if (registering && !displayName) {
        status('auth-status', 'Аты-жөніңізді жазыңыз.');
        return;
    }
    $('auth-submit').disabled = true;
    $('auth-toggle').disabled = true;
    status('auth-status', '');
    try {
        const result = registering
            ? await db.auth.signUp({
                email, password,
                options: { data: { display_name: displayName }, emailRedirectTo: new URL('./', location.href).href }
            })
            : await db.auth.signInWithPassword({ email, password });
        if (result.error) {
            status('auth-status', registering
                ? 'Тіркелу аяқталмады. Пошта мен құпиясөзді тексеріп, қайталап көріңіз.'
                : 'Кіру сәтсіз аяқталды. Пошта мен құпиясөзді және растау хатын тексеріңіз.');
        } else {
            $('password').value = '';
            if (registering && !result.data.session) {
                setRegistering(false);
                status('auth-status', 'Поштаңызға келген сілтемені ашып, тіркелгіні растаңыз.');
            }
        }
    } catch {
        status('auth-status', 'Қосылым үзілді. Қайталап көріңіз.');
    } finally {
        $('auth-submit').disabled = false;
        $('auth-toggle').disabled = false;
    }
};

$('sign-out').onclick = async () => {
    $('sign-out').disabled = true;
    try {
        const { error } = await db.auth.signOut({ scope: 'local' });
        if (error) status('chat-status', 'Шығу мүмкін болмады. Қайталап көріңіз.');
    } finally {
        $('sign-out').disabled = false;
    }
};

async function start() {
    if (!supabaseUrl || !/^sb_publishable_/.test(supabasePublishableKey)) {
        status('auth-status', 'Чат дерекқорға қосылмаған. Жоба әкімшісі config.js файлын баптауы қажет.');
        return;
    }
    try {
        const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2.49.4');
        db = createClient(supabaseUrl, supabasePublishableKey);
        db.auth.onAuthStateChange((_event, session) => {
            setTimeout(() => void showAccount(session?.user ?? null), 0);
        });
        $('auth-submit').disabled = false;
        $('auth-toggle').disabled = false;
        status('auth-status', '');
        setInterval(() => {
            if (!document.hidden && account) void refreshMessages(conversation);
        }, 4000);
        setInterval(() => {
            if (!document.hidden && account) void refreshPeople(account);
        }, 12000);
    } catch {
        status('auth-status', 'Чатқа қосылу мүмкін болмады. Баптауларды және интернет байланысын тексеріңіз.');
    }
}

void start();

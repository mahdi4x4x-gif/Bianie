const { Bot } = require("grammy");
const { Pool } = require("pg");
const fs = require("fs");
const path = require("path");

const MAX_MEDIA_BYTES = 2 * 1024 * 1024;
const MIN_STATEMENT_LENGTH = 45;
const MAX_CAPTION_CHARS = 650;
const MAX_MESSAGE_CHARS = 3500;

const requiredEnv = ["BOT_TOKEN", "OWNER_ID", "CHANNEL_ID"];
for (const key of requiredEnv) {
  if (!process.env[key]) {
    console.error(`Missing required environment variable: ${key}`);
    process.exit(1);
  }
}

const OWNER_ID = String(process.env.OWNER_ID).trim();
const CHANNEL_ID = String(process.env.CHANNEL_ID).trim();
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, "data.json");
const DATABASE_URL = process.env.DATABASE_URL;

function defaultData() {
  return { active: true, players: {} };
}

function loadData() {
  try {
    if (!fs.existsSync(DATA_FILE)) {
      const initial = defaultData();
      fs.writeFileSync(DATA_FILE, JSON.stringify(initial, null, 2));
      return initial;
    }
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    return {
      active: parsed.active !== false,
      players: parsed.players && typeof parsed.players === "object" ? parsed.players : {},
    };
  } catch (error) {
    console.error("Could not read data file:", error.message);
    return defaultData();
  }
}

let data = defaultData();
const sessions = new Map();
const bot = new Bot(process.env.BOT_TOKEN);
const pool = DATABASE_URL
  ? new Pool({
      connectionString: DATABASE_URL,
      ssl: process.env.DATABASE_SSL === "false" ? false : { rejectUnauthorized: false },
    })
  : null;

async function initializeStorage() {
  if (!pool) {
    data = loadData();
    console.log("Storage: data.json (set DATABASE_URL to use PostgreSQL).");
    return;
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS bot_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      active BOOLEAN NOT NULL DEFAULT TRUE
    );
    CREATE TABLE IF NOT EXISTS players (
      user_id TEXT PRIMARY KEY,
      country TEXT NOT NULL,
      added_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    INSERT INTO bot_settings (id, active)
    VALUES (1, TRUE)
    ON CONFLICT (id) DO NOTHING;
  `);

  const settingsResult = await pool.query("SELECT active FROM bot_settings WHERE id = 1");
  const playersResult = await pool.query("SELECT user_id, country, added_at FROM players ORDER BY added_at ASC");
  data = {
    active: settingsResult.rows[0]?.active !== false,
    players: Object.fromEntries(
      playersResult.rows.map((row) => [
        row.user_id,
        { country: row.country, addedAt: row.added_at?.toISOString?.() || String(row.added_at) },
      ]),
    ),
  };
  console.log(`Storage: PostgreSQL (${playersResult.rows.length} players loaded).`);
}

async function saveData() {
  if (pool) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO bot_settings (id, active) VALUES (1, $1)
         ON CONFLICT (id) DO UPDATE SET active = EXCLUDED.active`,
        [data.active],
      );
      await client.query("DELETE FROM players");
      for (const [userId, player] of Object.entries(data.players)) {
        await client.query(
          `INSERT INTO players (user_id, country, added_at)
           VALUES ($1, $2, COALESCE($3::timestamptz, NOW()))
           ON CONFLICT (user_id) DO UPDATE SET country = EXCLUDED.country`,
          [userId, player.country, player.addedAt || null],
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    return;
  }

  const directory = path.dirname(DATA_FILE);
  if (!fs.existsSync(directory)) fs.mkdirSync(directory, { recursive: true });
  const temporaryFile = `${DATA_FILE}.tmp`;
  fs.writeFileSync(temporaryFile, JSON.stringify(data, null, 2));
  fs.renameSync(temporaryFile, DATA_FILE);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function normalize(value) {
  return String(value)
    .trim()
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .toLowerCase();
}

const COUNTRY_EMOJIS = {
  "ایران": "🇮🇷",
  "جمهوری اسلامی ایران": "🇮🇷",
  iran: "🇮🇷",
  "ترکیه": "🇹🇷",
  turkey: "🇹🇷",
  "عراق": "🇮🇶",
  iraq: "🇮🇶",
  "افغانستان": "🇦🇫",
  afghanistan: "🇦🇫",
  "پاکستان": "🇵🇰",
  pakistan: "🇵🇰",
  "هند": "🇮🇳",
  india: "🇮🇳",
  "چین": "🇨🇳",
  china: "🇨🇳",
  "ژاپن": "🇯🇵",
  japan: "🇯🇵",
  "کره جنوبی": "🇰🇷",
  "کره شمالی": "🇰🇵",
  "روسیه": "🇷🇺",
  russia: "🇷🇺",
  "اوکراین": "🇺🇦",
  ukraine: "🇺🇦",
  "آلمان": "🇩🇪",
  germany: "🇩🇪",
  "فرانسه": "🇫🇷",
  france: "🇫🇷",
  "ایتالیا": "🇮🇹",
  italy: "🇮🇹",
  "اسپانیا": "🇪🇸",
  spain: "🇪🇸",
  "انگلیس": "🇬🇧",
  "بریتانیا": "🇬🇧",
  "انگلستان": "🇬🇧",
  uk: "🇬🇧",
  "آمریکا": "🇺🇸",
  "ایالات متحده": "🇺🇸",
  usa: "🇺🇸",
  "کانادا": "🇨🇦",
  canada: "🇨🇦",
  "استرالیا": "🇦🇺",
  australia: "🇦🇺",
  "برزیل": "🇧🇷",
  brazil: "🇧🇷",
  "مکزیک": "🇲🇽",
  mexico: "🇲🇽",
  "عربستان": "🇸🇦",
  "عربستان سعودی": "🇸🇦",
  "امارات": "🇦🇪",
  "امارات متحده عربی": "🇦🇪",
  "قطر": "🇶🇦",
  "کویت": "🇰🇼",
  "بحرین": "🇧🇭",
  "عمان": "🇴🇲",
  "اردن": "🇯🇴",
  "لبنان": "🇱🇧",
  "سوریه": "🇸🇾",
  "مصر": "🇪🇬",
  "آفریقای جنوبی": "🇿🇦",
  "نیجریه": "🇳🇬",
  "سوئد": "🇸🇪",
  "نروژ": "🇳🇴",
  "فنلاند": "🇫🇮",
  "هلند": "🇳🇱",
  "سوئیس": "🇨🇭",
  switzerland: "🇨🇭",
  poland: "🇵🇱",
  "لهستان": "🇵🇱",
  portugal: "🇵🇹",
  "پرتغال": "🇵🇹",
  greece: "🇬🇷",
  "یونان": "🇬🇷",
  "اسرائیل": "🇮🇱",
  israel: "🇮🇱",
};

function countryEmoji(country) {
  return COUNTRY_EMOJIS[normalize(country)] || "🌍";
}

function isOwner(userId) {
  return String(userId) === OWNER_ID;
}

function playerFor(userId) {
  return data.players[String(userId)];
}

function keyboardFor(userId) {
  return {
    inline_keyboard: [[{ text: "📜 بیانیه", callback_data: "statement_start" }]],
  };
}

function replyKeyboardFor(userId) {
  const rows = [["🚀 شروع"]];
  if (isOwner(userId)) rows.push(["🛠 پنل مدیریت"]);
  return {
    keyboard: rows,
    resize_keyboard: true,
    is_persistent: true,
  };
}

async function sendBold(chatId, text, extra = {}) {
  return bot.api.sendMessage(chatId, `<b>${escapeHtml(text)}</b>`, {
    parse_mode: "HTML",
    ...extra,
  });
}

async function sendHtml(chatId, html, extra = {}) {
  return bot.api.sendMessage(chatId, html, { parse_mode: "HTML", ...extra });
}

function mention(user) {
  const name = user.first_name || user.username || "کاربر";
  return `<a href="tg://user?id=${user.id}">${escapeHtml(name)}</a>`;
}

function quoteHtml(text) {
  return `<blockquote><b>${escapeHtml(text)}</b></blockquote>`;
}

function chunkText(text, size = MAX_MESSAGE_CHARS) {
  const chunks = [];
  for (let index = 0; index < text.length; index += size) {
    chunks.push(text.slice(index, index + size));
  }
  return chunks.length ? chunks : [""];
}

function clearSession(userId) {
  sessions.delete(String(userId));
}

async function handleStart(msg) {
  const userId = String(msg.from.id);
  if (!data.active && !isOwner(userId)) {
    return sendBold(msg.chat.id, "ربات در حال حاضر غیر فعال است❌");
  }

  const player = playerFor(userId);
  if (!player && !isOwner(userId)) {
    return sendBold(msg.chat.id, "کاربر گرامی، شما مجاز به استفاده از ربات نمی‌باشید ❌");
  }

  clearSession(userId);
  const country = player ? player.country : "مالک ربات";
  const text =
    `<b>👋 سلام ${mention(msg.from)}! خوش اومدی!</b>\n\n` +
    `<b>${countryEmoji(country)} کشور تو: ${escapeHtml(country)}</b>\n\n` +
    `<b>⚡️ آماده‌ای برای انتشار؟ از دکمه‌های پایین شروع کن!</b>`;

  await sendHtml(msg.chat.id, text, {
    reply_markup: keyboardFor(userId),
  });
  return sendBold(msg.chat.id, "از منوی پایین برای بازگشت به صفحه اصلی استفاده کن:", {
    reply_markup: replyKeyboardFor(userId),
  });
}

async function showAdminPanel(chatId, userId) {
  if (!isOwner(userId)) {
    return sendBold(chatId, "این بخش فقط برای مالک ربات فعال است ❌");
  }
  const status = data.active ? "روشن ✅" : "خاموش ❌";
  return sendHtml(
    chatId,
    `<b>🛠 پنل مدیریت</b>\n\n<b>وضعیت ربات: ${status}</b>\n<b>تعداد بازیکنان: ${Object.keys(data.players).length}</b>`,
    {
      reply_markup: {
        inline_keyboard: [
          [
            { text: "➕ ثبت بازیکن", callback_data: "admin_add" },
            { text: "➖ حذف بازیکن", callback_data: "admin_delete" },
          ],
          [
            { text: "👥 مشاهده بازیکنان", callback_data: "admin_list" },
            { text: "🌍 ویرایش کشور", callback_data: "admin_edit" },
          ],
          [{ text: data.active ? "🔴 خاموش کردن ربات" : "🟢 روشن کردن ربات", callback_data: "admin_toggle" }],
        ],
      },
    },
  );
}

async function handleMedia(msg) {
  const userId = String(msg.from.id);
  const session = sessions.get(userId);
  if (!session) return;
  if (session.step !== "awaiting_media") {
    if (session.step === "statement_text") {
      return sendBold(msg.chat.id, "🗣 رسانه دریافت شد. حالا لطفاً متن بیانیه را ارسال کنید.");
    }
    return;
  }

  const media = msg.photo
    ? { type: "photo", fileId: msg.photo[msg.photo.length - 1].file_id, size: msg.photo[msg.photo.length - 1].file_size }
    : msg.video
      ? { type: "video", fileId: msg.video.file_id, size: msg.video.file_size }
      : null;

  if (!media) {
    return sendBold(msg.chat.id, "❌ خطا، فایل ارسال شده شناسایی نشد.\n⚠️ لطفاً یک عکس یا ویدیو ارسال کنید.");
  }

  let fileSize = media.size || 0;
  if (!fileSize) {
    try {
      const fileInfo = await bot.api.getFile(media.fileId);
      fileSize = fileInfo.file_size || 0;
    } catch (error) {
      console.warn("Could not inspect media size:", error.message);
    }
  }

  if (fileSize > MAX_MEDIA_BYTES) {
    return sendBold(msg.chat.id, "❌ حجم رسانه بیشتر از حد مجاز است.\n⚠️ حداکثر حجم رسانه ۲ مگابایت می‌باشد.");
  }

  session.media = media;
  session.step = "statement_text";
  return sendBold(
    msg.chat.id,
    "✅ رسانه دریافت شد.\n\n🗣 لطفاً بیانیه خود را ارسال کنید.\n📏 بیانیه باید حداقل ۴ خط داشته باشد.",
  );
}

async function showPreview(msg, session) {
  const statement = session.statement;
  const previewPart = statement.slice(0, MAX_CAPTION_CHARS);
  const remaining = statement.slice(MAX_CAPTION_CHARS);
  const caption = `<b>📝 پیش‌نمایش بیانیه</b>\n\n${quoteHtml(previewPart)}`;
  const options = {
    caption,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [
          { text: "✅ تأیید و ارسال", callback_data: "statement_confirm" },
          { text: "❌ رد", callback_data: "statement_reject" },
        ],
      ],
    },
  };

  if (session.media.type === "photo") {
    await bot.api.sendPhoto(msg.chat.id, session.media.fileId, options);
  } else {
    await bot.api.sendVideo(msg.chat.id, session.media.fileId, options);
  }
  if (remaining) {
    for (const chunk of chunkText(remaining, MAX_MESSAGE_CHARS)) {
      await sendHtml(msg.chat.id, quoteHtml(chunk));
    }
  }
}

async function handleStatementText(msg) {
  const userId = String(msg.from.id);
  const session = sessions.get(userId);
  if (!session || session.step !== "statement_text") return;

  const statement = String(msg.text || "").trim();
  if (statement.length < MIN_STATEMENT_LENGTH) {
    return sendBold(msg.chat.id, "📏 بیانیه شما باید حداقل ۴ خط داشته باشد. لطفاً متن بیشتری بنویسید.");
  }

  session.statement = statement;
  session.step = "preview";
  return showPreview(msg, session);
}

async function publishStatement(userId, chatId) {
  const session = sessions.get(String(userId));
  const player = playerFor(userId) || (isOwner(userId) ? { country: "مالک ربات" } : null);
  if (!session || session.step !== "preview" || !session.media || !session.statement) {
    return sendBold(chatId, "این پیش‌نمایش منقضی شده است. دوباره از بخش بیانیه شروع کنید.");
  }
  if (!player) {
    clearSession(userId);
    return sendBold(chatId, "کاربر گرامی، شما مجاز به استفاده از ربات نمی‌باشید ❌");
  }

  session.step = "publishing";
  const header = `${countryEmoji(player.country)} بیانیه‌ای از طرف کشور ${player.country}`;
  const firstPart = session.statement.slice(0, MAX_CAPTION_CHARS);
  const rest = session.statement.slice(MAX_CAPTION_CHARS);
  const caption = `<b>${escapeHtml(header)}</b>\n\n${quoteHtml(firstPart)}`;
  const mediaOptions = { caption, parse_mode: "HTML" };

  try {
    if (session.media.type === "photo") {
      await bot.api.sendPhoto(CHANNEL_ID, session.media.fileId, mediaOptions);
    } else {
      await bot.api.sendVideo(CHANNEL_ID, session.media.fileId, mediaOptions);
    }
    if (rest) {
      for (const chunk of chunkText(rest)) {
        await sendHtml(CHANNEL_ID, quoteHtml(chunk));
      }
    }
    clearSession(userId);
    return sendBold(chatId, "✅ بیانیه با موفقیت به کانال ارسال شد.");
  } catch (error) {
    session.step = "preview";
    console.error("Could not publish statement:", error.message);
    return sendBold(
      chatId,
      "❌ ارسال به کانال انجام نشد. مطمئن شوید ربات در کانال ادمین است و CHANNEL_ID درست وارد شده است.",
    );
  }
}

async function processAdminText(msg, session) {
  const userId = String(msg.from.id);
  if (!isOwner(userId)) return;
  const text = String(msg.text || "").trim();

  if (text === "/cancel" || text === "لغو") {
    clearSession(userId);
    return sendBold(msg.chat.id, "عملیات لغو شد.");
  }

  if (session.step === "add_player_id") {
    if (!/^-?\d+$/.test(text)) return sendBold(msg.chat.id, "❌ آیدی باید عددی باشد. دوباره ارسال کنید یا «لغو» بزنید.");
    session.playerId = text;
    session.step = "add_player_country";
    return sendBold(msg.chat.id, "🌍 اسم کشور بازیکن را ارسال کنید.");
  }

  if (session.step === "add_player_country") {
    if (!text || text.length > 60) return sendBold(msg.chat.id, "❌ اسم کشور نامعتبر است. دوباره ارسال کنید.");
    data.players[session.playerId] = { country: text, addedAt: new Date().toISOString() };
    await saveData();
    clearSession(userId);
    return sendBold(msg.chat.id, `✅ بازیکن ${session.playerId} با کشور «${text}» ثبت شد.`);
  }

  if (session.step === "delete_player_id") {
    if (!/^-?\d+$/.test(text)) return sendBold(msg.chat.id, "❌ آیدی باید عددی باشد.");
    if (!data.players[text]) return sendBold(msg.chat.id, "❌ بازیکنی با این آیدی پیدا نشد.");
    delete data.players[text];
    await saveData();
    clearSession(userId);
    return sendBold(msg.chat.id, `✅ بازیکن ${text} حذف شد و دیگر به ربات دسترسی ندارد.`);
  }

  if (session.step === "edit_player_id") {
    if (!/^-?\d+$/.test(text)) return sendBold(msg.chat.id, "❌ آیدی باید عددی باشد.");
    if (!data.players[text]) return sendBold(msg.chat.id, "❌ بازیکنی با این آیدی پیدا نشد.");
    session.playerId = text;
    session.step = "edit_player_country";
    return sendBold(msg.chat.id, "🌍 اسم کشور جدید را ارسال کنید.");
  }

  if (session.step === "edit_player_country") {
    if (!text || text.length > 60) return sendBold(msg.chat.id, "❌ اسم کشور نامعتبر است.");
    data.players[session.playerId].country = text;
    await saveData();
    clearSession(userId);
    return sendBold(msg.chat.id, `✅ کشور بازیکن ${session.playerId} به «${text}» تغییر کرد.`);
  }
}

async function handleText(msg) {
  const userId = String(msg.from.id);
  const text = String(msg.text || "").trim();
  const session = sessions.get(userId);

  if (text === "/start" || text === "🚀 شروع") return handleStart(msg);
  if (text === "/admin" || text === "🛠 پنل مدیریت") return showAdminPanel(msg.chat.id, userId);

  if (!data.active && !isOwner(userId)) {
    return sendBold(msg.chat.id, "ربات در حال حاضر غیر فعال است❌");
  }
  if (!isOwner(userId) && !playerFor(userId)) {
    return sendBold(msg.chat.id, "کاربر گرامی، شما مجاز به استفاده از ربات نمی‌باشید ❌");
  }

  if (session && ["add_player_id", "add_player_country", "delete_player_id", "edit_player_id", "edit_player_country"].includes(session.step)) {
    return processAdminText(msg, session);
  }
  if (session && session.step === "awaiting_media") {
    return sendBold(msg.chat.id, "❌ خطا، فایل ارسال شده شناسایی نشد.\n⚠️ لطفاً یک عکس یا ویدیو ارسال کنید.");
  }
  if (session && session.step === "statement_text") return handleStatementText(msg);
  if (text === "لغو") {
    clearSession(userId);
    return sendBold(msg.chat.id, "عملیات لغو شد.");
  }
}

async function handleCallback(query) {
  const userId = String(query.from.id);
  const chatId = query.message.chat.id;
  const callback = query.data;
  await bot.api.answerCallbackQuery(query.id);

  if (callback === "admin_panel") return showAdminPanel(chatId, userId);
  if (callback.startsWith("admin_") && !isOwner(userId)) return sendBold(chatId, "این بخش فقط برای مالک ربات فعال است ❌");

  if (callback === "statement_start") {
    if (!data.active && !isOwner(userId)) return sendBold(chatId, "ربات در حال حاضر غیر فعال است❌");
    if (!isOwner(userId) && !playerFor(userId)) return sendBold(chatId, "کاربر گرامی، شما مجاز به استفاده از ربات نمی‌باشید ❌");
    sessions.set(userId, { step: "awaiting_media" });
    return sendBold(chatId, "👋 کاربر گرامی، خوش آمدید!\n\n🏞 لطفاً رسانه خود را ارسال کنید. (عکس یا ویدیو)\n⚠️ حجم رسانه حداکثر ۲ مگابایت می‌باشد.");
  }

  if (callback === "statement_confirm") return publishStatement(userId, chatId);
  if (callback === "statement_reject") {
    clearSession(userId);
    return sendBold(chatId, "❌ بیانیه رد شد و ارسال نشد.");
  }

  if (callback === "admin_add") {
    sessions.set(userId, { step: "add_player_id" });
    return sendBold(chatId, "🆔 آیدی عددی بازیکن را ارسال کنید.\nبرای لغو، «لغو» را بفرستید.");
  }
  if (callback === "admin_delete") {
    sessions.set(userId, { step: "delete_player_id" });
    return sendBold(chatId, "🆔 آیدی عددی بازیکن برای حذف را ارسال کنید.");
  }
  if (callback === "admin_edit") {
    sessions.set(userId, { step: "edit_player_id" });
    return sendBold(chatId, "🆔 آیدی عددی بازیکن را برای ویرایش کشور ارسال کنید.");
  }
  if (callback === "admin_list") {
    const entries = Object.entries(data.players);
    if (!entries.length) return sendBold(chatId, "👥 هنوز هیچ بازیکنی ثبت نشده است.");
    const lines = entries.map(([id, player], index) => `${index + 1}. 🆔 ${id}\n   ${countryEmoji(player.country)} ${player.country}`);
    for (const chunk of chunkText(lines.join("\n\n"), MAX_MESSAGE_CHARS)) {
      await sendBold(chatId, `👥 فهرست بازیکنان:\n\n${chunk}`);
    }
    return;
  }
  if (callback === "admin_toggle") {
    data.active = !data.active;
    await saveData();
    await sendBold(chatId, data.active ? "🟢 ربات روشن شد. بازیکنان مجاز می‌توانند استفاده کنند." : "🔴 ربات خاموش شد. هیچ بازیکنی نمی‌تواند استفاده کند.");
    return showAdminPanel(chatId, userId);
  }
}

bot.on("message", async (ctx) => {
  const msg = ctx.message;
  if (!msg) return;
  try {
    if (msg.photo || msg.video) return handleMedia(msg);
    if (msg.text) return handleText(msg);
    const session = sessions.get(String(msg.from.id));
    if (session && session.step === "awaiting_media") {
      return sendBold(msg.chat.id, "❌ خطا، فایل ارسال شده شناسایی نشد.\n⚠️ لطفاً یک عکس یا ویدیو ارسال کنید.");
    }
  } catch (error) {
    console.error("Message handler error:", error);
    await sendBold(msg.chat.id, "❌ خطایی رخ داد. لطفاً دوباره تلاش کنید.");
  }
});

bot.on("callback_query:data", async (ctx) => {
  const query = ctx.callbackQuery;
  try {
    await handleCallback(query);
  } catch (error) {
    console.error("Callback handler error:", error);
    if (query.message) await sendBold(query.message.chat.id, "❌ خطایی رخ داد. لطفاً دوباره تلاش کنید.");
  }
});

bot.catch((error) => {
  console.error("Telegram bot error:", error.error?.message || error.message);
});

initializeStorage()
  .then(() => {
    bot.start({
      onStart: () => console.log("Telegram statement bot is running."),
    });
  })
  .catch((error) => {
    console.error("Could not initialize storage:", error.message);
    process.exit(1);
  });

async function shutdown(signal) {
  console.log(`${signal} received, stopping bot.`);
  bot.stop();
  if (pool) await pool.end();
  process.exit(0);
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
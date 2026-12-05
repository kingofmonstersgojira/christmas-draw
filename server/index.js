import { randomBytes, scryptSync, timingSafeEqual } from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import express from "express";
import { openDatabase, isPublished, databasePath } from "./db.js";
import { acquireDrawLock, blobEtag, readFreshDraw, releaseDrawLock, restoreDraw, saveDraw } from "./persist.js";
import { derangement } from "./draw.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const config = loadConfig();
await restoreDraw(databasePath(root));
let db = openDatabase(root);
export const ready = Promise.resolve();

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, "config.json"), "utf8"));
  } catch {
    return { port: process.env.PORT || 3000 };
  }
}

const IDEA_KINDS = {
  food: "Food",
  game: "A game",
  plan: "Something to do",
};
const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));

function replaceDatabase(bytes) {
  const file = databasePath(root);
  try { db.close(); } catch { /* the file is being replaced */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  for (const extra of ["-wal", "-shm"]) {
    try { fs.unlinkSync(file + extra); } catch { /* no leftover journal */ }
  }
  db = openDatabase(root);
}

async function ensureFresh() {
  const bytes = await readFreshDraw(databasePath(root));
  if (bytes) replaceDatabase(bytes);
}

let drawQueue = Promise.resolve();
function enqueueDraw(task) {
  const run = drawQueue.then(task, task);
  drawQueue = run.then(() => undefined, () => undefined);
  return run;
}

app.use((req, res, next) => {
  if (!req.path.startsWith("/api")) return next();
  enqueueDraw(async () => {
    const mutating = req.method !== "GET" && req.method !== "HEAD";
    let locked = false;
    try {
      await ensureFresh();
      if (mutating && process.env.BLOB_READ_WRITE_TOKEN) {
        await acquireDrawLock();
        locked = true;
        await ensureFresh();
      }
      const etag = blobEtag();
      await new Promise((resolve) => {
        const send = res.json.bind(res);
        let answered = false;
        res.json = async (body) => {
          if (answered) return send(body);
          answered = true;
          try {
            if (mutating && process.env.BLOB_READ_WRITE_TOKEN) {
              try { db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch { /* the main file still holds the rows */ }
              await saveDraw(databasePath(root), etag);
            }
            await send(body);
          } catch (error) {
            console.error("Could not save the draw.", error);
            if (!res.headersSent) {
              res.status(503);
              await send({ error: "Could not save the gathering. Try again." });
            }
          } finally {
            resolve();
          }
        };
        try {
          next();
        } catch (error) {
          console.error(error);
          if (!answered && !res.headersSent) {
            answered = true;
            res.status(500).json({ error: "Something went wrong." });
          }
          resolve();
        }
      });
    } catch (error) {
      if (!res.headersSent) {
        res.status(error.status || 503).json({ error: error.message || "The gathering is busy. Try again." });
      }
    } finally {
      if (locked) await releaseDrawLock();
    }
  }).catch((error) => {
    if (!res.headersSent) next(error);
  });
});

const attempts = new Map();

function fail(res, status, error) {
  return res.status(status).json({ error });
}

function rateLimit(req, res, next) {
  const now = Date.now();
  const key = req.ip || "local";
  let bucket = attempts.get(key);
  if (!bucket || now > bucket.reset) {
    bucket = { count: 0, reset: now + 10 * 60 * 1000 };
  }
  bucket.count += 1;
  attempts.set(key, bucket);
  if (bucket.count > 20) {
    return fail(res, 429, "Too many tries. Wait a few minutes and try again.");
  }
  return next();
}

function hashPin(pin) {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(pin, salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPin(pin, stored) {
  const [salt, hash] = String(stored).split(":");
  if (!salt || !hash) return false;
  const next = scryptSync(String(pin), salt, 32);
  const prev = Buffer.from(hash, "hex");
  if (next.length !== prev.length) return false;
  return timingSafeEqual(next, prev);
}

function codesMatch(given, expected) {
  const a = Buffer.from(String(given || ""));
  const b = Buffer.from(String(expected || ""));
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

function cleanText(value, { min, max, label }) {
  const text = String(value ?? "").trim().replace(/\s+/g, " ");
  if (text.length < min || text.length > max) {
    return { error: `${label} needs ${min} to ${max} characters.` };
  }
  return { text };
}

function optionalText(value, max, label) {
  const text = String(value ?? "").trim().replace(/\s+/g, " ");
  if (text.length > max) return { error: `${label} needs at most ${max} characters.` };
  return { text };
}

function makeCode(length) {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = randomBytes(length);
  return [...bytes].map((byte) => alphabet[byte % alphabet.length]).join("");
}

function publicEvent(group) {
  return {
    groupName: group.group_name,
    budgetMin: group.budget_min,
    budgetMax: group.budget_max,
    currency: group.currency,
    location: group.party_location,
    time: group.party_time,
    partyTheme: group.party_theme,
    welcome: group.welcome_note,
  };
}

function starterThemes(group) {
  const raw = group.starter_themes;
  if (!raw) return [];
  try {
    const labels = JSON.parse(raw);
    if (!Array.isArray(labels)) return [];
    return labels.map((label) => ({
      key: `preset:${String(label).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24)}`,
      label: String(label),
    }));
  } catch {
    return [];
  }
}

function drawRow(groupId) {
  return db.prepare("SELECT * FROM group_draw WHERE group_id = ?").get(groupId);
}

function themeIsFinal(groupId) {
  return Boolean(drawRow(groupId)?.theme_finalized);
}

function registrationClosed(groupId) {
  const row = drawRow(groupId);
  return Boolean(row?.registration_closed) || Boolean(row?.published);
}

function playerCount(groupId) {
  return db.prepare("SELECT COUNT(*) AS n FROM users WHERE group_id = ?").get(groupId).n;
}

function themeCatalog(group) {
  const suggestions = db.prepare(
    "SELECT id, label FROM group_suggestions WHERE group_id = ? ORDER BY id",
  ).all(group.id);
  const choices = [
    ...starterThemes(group),
    ...suggestions.map((suggestion) => ({
      key: `suggestion:${suggestion.id}`,
      label: suggestion.label,
    })),
  ];
  const grouped = db.prepare(`
    SELECT v.choice_key, COUNT(*) AS votes
    FROM theme_votes v
    JOIN users u ON u.id = v.user_id
    WHERE u.group_id = ?
    GROUP BY v.choice_key
  `).all(group.id);
  const counts = new Map(grouped.map((row) => [row.choice_key, row.votes]));
  const tallies = choices.map((choice) => ({
    ...choice,
    votes: counts.get(choice.key) || 0,
  }));
  const totalVotes = tallies.reduce((sum, choice) => sum + choice.votes, 0);
  const top = tallies.reduce((max, choice) => Math.max(max, choice.votes), 0);
  const leaders = top > 0 ? tallies.filter((choice) => choice.votes === top) : [];
  return { choices: tallies, totalVotes, leaders };
}

function tryFinalizeTheme(groupId) {
  if (themeIsFinal(groupId) || !registrationClosed(groupId)) return false;
  const players = playerCount(groupId);
  const votes = db.prepare(`
    SELECT COUNT(*) AS n
    FROM theme_votes v
    JOIN users u ON u.id = v.user_id
    WHERE u.group_id = ?
  `).get(groupId).n;
  if (players < 1 || votes < players) return false;
  db.prepare("UPDATE group_draw SET theme_finalized = 1 WHERE group_id = ?").run(groupId);
  return true;
}

function requestOrigin(req) {
  const proto = String(req.get("x-forwarded-proto") || req.protocol || "https").split(",")[0].trim();
  const host = String(req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim();
  return `${proto}://${host}`;
}

function loadGroup(req, res, next) {
  const slug = String(req.get("x-group") || "").trim().toLowerCase();
  const group = slug ? db.prepare("SELECT * FROM groups WHERE slug = ?").get(slug) : null;
  if (!group) return fail(res, 404, "This link does not match a gathering.");
  req.group = group;
  return next();
}

function requireUser(req, res, next) {
  const header = req.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return fail(res, 401, "Log in first.");
  const session = db.prepare("SELECT user_id FROM sessions WHERE token = ?").get(token);
  if (!session) return fail(res, 401, "Log in first.");
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(session.user_id);
  if (!user || user.group_id !== req.group.id) return fail(res, 401, "Log in on this gathering.");
  req.user = user;
  req.token = token;
  return next();
}

function adminMatches(given, stored) {
  const value = String(stored || "");
  if (value.includes(":")) return verifyPin(given, value);
  return codesMatch(given, value);
}

function requireOrganizer(req, res, next) {
  const code = req.get("x-organizer-code") || "";
  if (!adminMatches(code, req.group.admin_code)) {
    return fail(res, 401, "That admin PIN does not match this gathering.");
  }
  return next();
}

function publicProfile(user) {
  return {
    id: user.id,
    username: user.username,
    realName: user.real_name,
    wishText: user.wish_text || "",
    message: user.message || "",
    lookahead: user.lookahead || "",
  };
}

function readGathering(body, current) {
  const groupName = cleanText(body.groupName, { min: 2, max: 40, label: "Group name" });
  if (groupName.error) return groupName;
  const budgetMin = Number(body.budgetMin);
  const budgetMax = Number(body.budgetMax);
  if (!Number.isFinite(budgetMin) || !Number.isFinite(budgetMax) || budgetMin <= 0 || budgetMax < budgetMin) {
    return { error: "Set a budget with a low number and a high number above it." };
  }
  const currency = cleanText(body.currency || "$", { min: 1, max: 8, label: "Currency" });
  if (currency.error) return currency;
  const location = optionalText(body.location, 120, "Location");
  if (location.error) return location;
  const time = optionalText(body.time, 80, "Time");
  if (time.error) return time;
  const partyTheme = optionalText(body.partyTheme, 80, "Party theme");
  if (partyTheme.error) return partyTheme;
  const welcome = optionalText(body.welcome, 120, "Welcome line");
  if (welcome.error) return welcome;
  let starter = current?.starter_themes || "";
  if (body.starterThemes != null) {
    const labels = String(body.starterThemes)
      .split("\n")
      .map((line) => line.trim().replace(/\s+/g, " "))
      .filter(Boolean);
    if (labels.some((line) => line.length < 2 || line.length > 30)) {
      return { error: "Each gift theme needs 2 to 30 characters." };
    }
    const unique = [];
    for (const label of labels) {
      if (!unique.some((item) => item.toLowerCase() === label.toLowerCase())) unique.push(label);
    }
    starter = JSON.stringify(unique);
  }
  return {
    groupName: groupName.text,
    budgetMin,
    budgetMax,
    currency: currency.text,
    location: location.text,
    time: time.text,
    partyTheme: partyTheme.text,
    welcome: welcome.text,
    starter,
  };
}

function statePayload(group) {
  const { leaders, totalVotes } = themeCatalog(group);
  const row = drawRow(group.id);
  return {
    published: Boolean(row.published),
    registrationClosed: registrationClosed(group.id),
    themeFinalized: Boolean(row.theme_finalized),
    playerCount: playerCount(group.id),
    voteCount: totalVotes,
    event: publicEvent(group),
    leaders: leaders.map((leader) => ({ label: leader.label, votes: leader.votes })),
    players: db.prepare(
      "SELECT real_name FROM users WHERE group_id = ? ORDER BY created_at, id",
    ).all(group.id).map((user) => ({ realName: user.real_name })),
  };
}

function organizerPayload(group) {
  const users = db.prepare(`
    SELECT u.id, u.username, u.real_name, u.wish_text,
           CASE WHEN v.user_id IS NULL THEN 0 ELSE 1 END AS has_voted
    FROM users u
    LEFT JOIN theme_votes v ON v.user_id = u.id
    WHERE u.group_id = ?
    ORDER BY u.created_at, u.id
  `).all(group.id);
  const row = drawRow(group.id);
  const assignments = db.prepare(`
    SELECT a.giver_id, a.receiver_id
    FROM assignments a
    JOIN users g ON g.id = a.giver_id
    WHERE g.group_id = ?
  `).all(group.id);
  const byId = new Map(users.map((user) => [user.id, user]));
  return {
    slug: group.slug,
    published: Boolean(row.published),
    registrationClosed: Boolean(row.registration_closed) || Boolean(row.published),
    themeFinalized: Boolean(row.theme_finalized),
    voteCount: users.filter((user) => user.has_voted).length,
    event: publicEvent(group),
    starterThemes: starterThemes(group).map((theme) => theme.label).join("\n"),
    players: users.map((user) => ({
      id: user.id,
      username: user.username,
      realName: user.real_name,
      hasVoted: Boolean(user.has_voted),
      hasWish: Boolean(String(user.wish_text || "").trim()),
    })),
    pairings: assignments.map((assignment) => {
      const giver = byId.get(assignment.giver_id);
      const receiver = byId.get(assignment.receiver_id);
      return {
        giver: giver?.real_name || "Missing",
        receiver: receiver?.real_name || "Missing",
        wishText: receiver?.wish_text || "",
      };
    }),
  };
}

app.post("/api/host/groups", rateLimit, (req, res) => {
  const gathering = readGathering(req.body || {}, null);
  if (gathering.error) return fail(res, 400, gathering.error);
  let slug = "";
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const next = makeCode(6);
    if (!db.prepare("SELECT id FROM groups WHERE slug = ?").get(next)) {
      slug = next;
      break;
    }
  }
  if (!slug) return fail(res, 500, "Could not make a link. Try again.");
  const setupToken = randomBytes(24).toString("hex");
  const info = db.prepare(`
    INSERT INTO groups (
      slug, admin_code, group_name, budget_min, budget_max, currency,
      party_location, party_time, party_theme, welcome_note, starter_themes, setup_token
    ) VALUES (?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    slug,
    gathering.groupName,
    gathering.budgetMin,
    gathering.budgetMax,
    gathering.currency,
    gathering.location,
    gathering.time,
    gathering.partyTheme,
    gathering.welcome,
    gathering.starter,
    setupToken,
  );
  db.prepare("INSERT INTO group_draw (group_id) VALUES (?)").run(info.lastInsertRowid);
  const group = db.prepare("SELECT * FROM groups WHERE id = ?").get(info.lastInsertRowid);
  return res.status(201).json({
    slug: group.slug,
    setupToken,
    event: publicEvent(group),
  });
});

app.post("/api/host/pin", rateLimit, (req, res) => {
  const slug = String(req.body?.slug || "").trim().toLowerCase();
  const group = slug ? db.prepare("SELECT * FROM groups WHERE slug = ?").get(slug) : null;
  if (!group || !group.setup_token || !codesMatch(req.body?.setupToken, group.setup_token)) {
    return fail(res, 401, "This gathering is already saved. Open it with the admin PIN.");
  }
  const pin = String(req.body?.pin ?? "");
  if (!/^\d{4}$/.test(pin)) return fail(res, 400, "The admin PIN needs to be 4 digits.");
  db.prepare("UPDATE groups SET admin_code = ?, setup_token = '' WHERE id = ?").run(hashPin(pin), group.id);
  return res.json({ ok: true, slug: group.slug });
});

app.get("/api/state", loadGroup, (req, res) => {
  res.json(statePayload(req.group));
});

app.post("/api/register", rateLimit, loadGroup, (req, res) => {
  if (registrationClosed(req.group.id)) {
    return fail(res, 403, "Registration is closed, so new names are closed.");
  }
  const username = cleanText(req.body?.username, { min: 3, max: 20, label: "Username" });
  if (username.error) return fail(res, 400, username.error);
  if (!/^[a-zA-Z0-9_]+$/.test(username.text)) {
    return fail(res, 400, "Username can use letters, numbers, and underscores.");
  }
  const pin = String(req.body?.pin ?? "");
  if (!/^\d{4}$/.test(pin)) return fail(res, 400, "PIN needs to be 4 digits.");
  const realName = cleanText(req.body?.realName, { min: 1, max: 40, label: "Real name" });
  if (realName.error) return fail(res, 400, realName.error);
  const existing = db.prepare("SELECT id FROM users WHERE group_id = ? AND username = ?").get(req.group.id, username.text);
  if (existing) return fail(res, 409, "That username is taken. Pick another, or log in.");
  const info = db.prepare(`
    INSERT INTO users (group_id, username, pin_hash, real_name, wish_text, wish_price, message)
    VALUES (?, ?, ?, ?, '', 0, '')
  `).run(req.group.id, username.text, hashPin(pin), realName.text);
  const token = randomBytes(32).toString("hex");
  db.prepare("INSERT INTO sessions (token, user_id) VALUES (?, ?)").run(token, info.lastInsertRowid);
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(info.lastInsertRowid);
  return res.status(201).json({ token, user: publicProfile(user), published: false });
});

app.post("/api/login", rateLimit, loadGroup, (req, res) => {
  const username = String(req.body?.username ?? "").trim();
  const pin = String(req.body?.pin ?? "");
  const user = db.prepare("SELECT * FROM users WHERE group_id = ? AND username = ? COLLATE NOCASE").get(req.group.id, username);
  if (user && verifyPin(pin, user.pin_hash)) {
    const token = randomBytes(32).toString("hex");
    db.prepare("INSERT INTO sessions (token, user_id) VALUES (?, ?)").run(token, user.id);
    return res.json({ token, user: publicProfile(user), published: isPublished(db, req.group.id) });
  }
  if (!user) {
    const others = db.prepare(`
      SELECT g.slug, g.group_name
      FROM users u
      JOIN groups g ON g.id = u.group_id
      WHERE u.username = ? COLLATE NOCASE AND u.group_id <> ?
    `).all(username, req.group.id);
    if (others.length) {
      const other = others[0];
      return fail(res, 401, `That login is for a different gathering, ${other.group_name}. Open ${requestOrigin(req)}/g/${other.slug}`);
    }
  }
  return fail(res, 401, "That username and PIN do not match.");
});

app.post("/api/logout", loadGroup, requireUser, (req, res) => {
  db.prepare("DELETE FROM sessions WHERE token = ?").run(req.token);
  res.json({ ok: true });
});

app.get("/api/me", loadGroup, requireUser, (req, res) => {
  res.json({ user: publicProfile(req.user), published: isPublished(db, req.group.id) });
});

app.patch("/api/me", loadGroup, requireUser, (req, res) => {
  if (isPublished(db, req.group.id)) {
    return fail(res, 403, "The draw is published, so wishes are locked.");
  }
  const realName = cleanText(req.body?.realName, { min: 1, max: 40, label: "Real name" });
  if (realName.error) return fail(res, 400, realName.error);
  if (!themeIsFinal(req.group.id)) {
    db.prepare("UPDATE users SET real_name = ? WHERE id = ?").run(realName.text, req.user.id);
    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
    return res.json({ user: publicProfile(user), published: false });
  }
  const wishText = cleanText(req.body?.wishText, { min: 2, max: 280, label: "Wish" });
  if (wishText.error) return fail(res, 400, wishText.error);
  const message = cleanText(req.body?.message, { min: 2, max: 280, label: "Message" });
  if (message.error) return fail(res, 400, message.error);
  db.prepare(`
    UPDATE users
    SET real_name = ?, wish_text = ?, message = ?
    WHERE id = ?
  `).run(realName.text, wishText.text, message.text, req.user.id);
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  return res.json({ user: publicProfile(user), published: false });
});

app.get("/api/themes", loadGroup, (req, res) => {
  const catalog = themeCatalog(req.group);
  let myVote = null;
  const header = req.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (token) {
    const session = db.prepare(`
      SELECT u.id
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token = ? AND u.group_id = ?
    `).get(token, req.group.id);
    if (session) {
      const vote = db.prepare("SELECT choice_key FROM theme_votes WHERE user_id = ?").get(session.id);
      myVote = vote?.choice_key || null;
    }
  }
  const row = drawRow(req.group.id);
  res.json({
    ...catalog,
    myVote,
    published: Boolean(row.published),
    registrationClosed: registrationClosed(req.group.id),
    themeFinalized: Boolean(row.theme_finalized),
    playerCount: playerCount(req.group.id),
  });
});

app.post("/api/themes/suggestions", loadGroup, requireUser, (req, res) => {
  if (registrationClosed(req.group.id) || themeIsFinal(req.group.id)) {
    return fail(res, 403, "The theme list is closed.");
  }
  const label = cleanText(req.body?.label, { min: 2, max: 30, label: "Theme" });
  if (label.error) return fail(res, 400, label.error);
  const presetHit = starterThemes(req.group).some((preset) => preset.label.toLowerCase() === label.text.toLowerCase());
  if (presetHit) return fail(res, 409, "That theme is already on the list.");
  const existing = db.prepare(
    "SELECT id, label FROM group_suggestions WHERE group_id = ? AND label = ? COLLATE NOCASE",
  ).get(req.group.id, label.text);
  if (existing) {
    return res.json({ suggestion: { key: `suggestion:${existing.id}`, label: existing.label }, created: false });
  }
  const info = db.prepare(
    "INSERT INTO group_suggestions (group_id, user_id, label) VALUES (?, ?, ?)",
  ).run(req.group.id, req.user.id, label.text);
  return res.status(201).json({
    suggestion: { key: `suggestion:${info.lastInsertRowid}`, label: label.text },
    created: true,
  });
});

app.post("/api/themes/vote", loadGroup, requireUser, (req, res) => {
  if (themeIsFinal(req.group.id)) return fail(res, 403, "The theme is final. Votes are closed.");
  const already = db.prepare("SELECT choice_key FROM theme_votes WHERE user_id = ?").get(req.user.id);
  if (already) return fail(res, 409, "You already voted. Each person can vote only once.");
  const choiceKey = String(req.body?.choiceKey || "");
  const catalog = themeCatalog(req.group);
  if (!catalog.choices.some((choice) => choice.key === choiceKey)) {
    return fail(res, 400, "Pick a theme from the list.");
  }
  db.prepare(
    "INSERT INTO theme_votes (user_id, choice_key, updated_at) VALUES (?, ?, datetime('now'))",
  ).run(req.user.id, choiceKey);
  const finalized = tryFinalizeTheme(req.group.id);
  const next = themeCatalog(req.group);
  const row = drawRow(req.group.id);
  return res.json({
    ...next,
    myVote: choiceKey,
    published: Boolean(row.published),
    registrationClosed: registrationClosed(req.group.id),
    themeFinalized: finalized || Boolean(row.theme_finalized),
    playerCount: playerCount(req.group.id),
  });
});

app.get("/api/wall", loadGroup, (req, res) => {
  const published = isPublished(db, req.group.id);
  const older = db.prepare(`
    SELECT username, real_name, lookahead AS message, created_at
    FROM users
    WHERE group_id = ? AND trim(lookahead) <> ''
  `).all(req.group.id);
  const newer = db.prepare(`
    SELECT u.username, u.real_name, n.message, n.created_at
    FROM wall_notes n
    JOIN users u ON u.id = n.user_id
    WHERE u.group_id = ?
  `).all(req.group.id);
  const notes = [...older, ...newer].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.username.localeCompare(b.username));
  res.json({
    published,
    notes: notes.map((row) => ({
      username: row.username,
      realName: row.real_name,
      message: row.message,
    })),
  });
});

app.put("/api/wall/mine", loadGroup, requireUser, (req, res) => {
  const lookahead = cleanText(req.body?.lookahead, { min: 2, max: 2000, label: "Wall note" });
  if (lookahead.error) return fail(res, 400, lookahead.error);
  db.prepare("INSERT INTO wall_notes (user_id, message) VALUES (?, ?)").run(req.user.id, lookahead.text);
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  return res.json({ user: publicProfile(user) });
});

app.get("/api/match", loadGroup, requireUser, (req, res) => {
  if (!isPublished(db, req.group.id)) return res.json({ published: false, match: null });
  const assignment = db.prepare("SELECT receiver_id FROM assignments WHERE giver_id = ?").get(req.user.id);
  if (!assignment) return fail(res, 404, "You were not in the draw.");
  const receiver = db.prepare("SELECT * FROM users WHERE id = ? AND group_id = ?").get(assignment.receiver_id, req.group.id);
  if (!receiver) return fail(res, 404, "You were not in the draw.");
  return res.json({
    published: true,
    match: {
      realName: receiver.real_name,
      username: receiver.username,
      wishText: receiver.wish_text,
      message: receiver.message,
      budgetMin: req.group.budget_min,
      budgetMax: req.group.budget_max,
      currency: req.group.currency,
    },
  });
});

app.get("/api/organizer", loadGroup, requireOrganizer, (req, res) => {
  res.json(organizerPayload(req.group));
});

app.post("/api/organizer/shuffle", loadGroup, requireOrganizer, (req, res) => {
  if (isPublished(db, req.group.id)) return fail(res, 403, "The draw is already published.");
  if (!themeIsFinal(req.group.id)) return fail(res, 403, "Close the vote before the shuffle.");
  const missing = db.prepare(
    "SELECT COUNT(*) AS n FROM users WHERE group_id = ? AND trim(wish_text) = ''",
  ).get(req.group.id).n;
  if (missing) return fail(res, 400, "Wait until every person has written a wish.");
  const users = db.prepare("SELECT id FROM users WHERE group_id = ? ORDER BY id").all(req.group.id);
  let pairs;
  try {
    pairs = derangement(users.map((user) => user.id));
  } catch (error) {
    return fail(res, error.status || 400, error.message);
  }
  db.exec("BEGIN");
  try {
    const ids = users.map((user) => user.id);
    db.prepare(`DELETE FROM assignments WHERE giver_id IN (${ids.map(() => "?").join(",")})`).run(...ids);
    const insert = db.prepare("INSERT INTO assignments (giver_id, receiver_id) VALUES (?, ?)");
    for (const pair of pairs) insert.run(pair.giverId, pair.receiverId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return res.json({ published: false, desk: organizerPayload(req.group) });
});

app.post("/api/organizer/publish", loadGroup, requireOrganizer, (req, res) => {
  if (isPublished(db, req.group.id)) return res.json({ published: true });
  if (!themeIsFinal(req.group.id)) return fail(res, 400, "Close the vote before you publish.");
  const missing = db.prepare(
    "SELECT COUNT(*) AS n FROM users WHERE group_id = ? AND trim(wish_text) = ''",
  ).get(req.group.id).n;
  if (missing) return fail(res, 400, "Wait until every person has written a wish.");
  const userIds = db.prepare("SELECT id FROM users WHERE group_id = ? ORDER BY id").all(req.group.id).map((row) => row.id);
  const giverIds = db.prepare(`
    SELECT a.giver_id
    FROM assignments a
    JOIN users u ON u.id = a.giver_id
    WHERE u.group_id = ?
    ORDER BY a.giver_id
  `).all(req.group.id).map((row) => row.giver_id);
  if (userIds.length < 2 || giverIds.length !== userIds.length || giverIds.some((id, index) => id !== userIds[index])) {
    return fail(res, 400, "Shuffle again so every person who joined has a match.");
  }
  const selfMatch = db.prepare(`
    SELECT 1 FROM assignments a
    JOIN users u ON u.id = a.giver_id
    WHERE u.group_id = ? AND a.giver_id = a.receiver_id
  `).get(req.group.id);
  if (selfMatch) return fail(res, 400, "Shuffle again. Someone was paired with themselves.");
  db.prepare(`
    UPDATE group_draw
    SET published = 1, registration_closed = 1, published_at = datetime('now')
    WHERE group_id = ?
  `).run(req.group.id);
  return res.json({ published: true, themeFinalized: true });
});

app.put("/api/organizer/event", loadGroup, requireOrganizer, (req, res) => {
  const gathering = readGathering(req.body || {}, req.group);
  if (gathering.error) return fail(res, 400, gathering.error);
  const people = playerCount(req.group.id);
  const budgetChanged = gathering.budgetMin !== req.group.budget_min
    || gathering.budgetMax !== req.group.budget_max
    || gathering.currency !== req.group.currency;
  if (people > 0 && budgetChanged) {
    return fail(res, 403, "The budget stays put once someone has joined.");
  }
  const votes = db.prepare(`
    SELECT COUNT(*) AS n FROM theme_votes v
    JOIN users u ON u.id = v.user_id
    WHERE u.group_id = ?
  `).get(req.group.id).n;
  if (votes > 0 && gathering.starter !== req.group.starter_themes) {
    return fail(res, 403, "Themes stay put once someone has voted.");
  }
  db.prepare(`
    UPDATE groups
    SET group_name = ?, budget_min = ?, budget_max = ?, currency = ?, party_location = ?, party_time = ?,
        party_theme = ?, welcome_note = ?, starter_themes = ?
    WHERE id = ?
  `).run(
    gathering.groupName,
    gathering.budgetMin,
    gathering.budgetMax,
    gathering.currency,
    gathering.location,
    gathering.time,
    gathering.partyTheme,
    gathering.welcome,
    gathering.starter,
    req.group.id,
  );
  const group = db.prepare("SELECT * FROM groups WHERE id = ?").get(req.group.id);
  return res.json({ event: publicEvent(group) });
});

app.post("/api/organizer/close-vote", loadGroup, requireOrganizer, (req, res) => {
  if (isPublished(db, req.group.id)) return fail(res, 403, "The draw is already published.");
  if (!themeIsFinal(req.group.id)) {
    const votes = db.prepare(`
      SELECT COUNT(*) AS n FROM theme_votes v
      JOIN users u ON u.id = v.user_id
      WHERE u.group_id = ?
    `).get(req.group.id).n;
    if (votes < 1) return fail(res, 400, "Nobody has voted yet.");
    db.prepare("UPDATE group_draw SET theme_finalized = 1 WHERE group_id = ?").run(req.group.id);
  }
  const players = playerCount(req.group.id);
  const votes = db.prepare(`
    SELECT COUNT(*) AS n FROM theme_votes v
    JOIN users u ON u.id = v.user_id
    WHERE u.group_id = ?
  `).get(req.group.id).n;
  return res.json({
    registrationClosed: registrationClosed(req.group.id),
    themeFinalized: true,
    playerCount: players,
    voteCount: votes,
  });
});

app.post("/api/organizer/close-registration", loadGroup, requireOrganizer, (req, res) => {
  if (isPublished(db, req.group.id)) return fail(res, 403, "The draw is already published.");
  const players = playerCount(req.group.id);
  if (players < 1) return fail(res, 400, "Nobody has joined yet.");
  db.prepare("UPDATE group_draw SET registration_closed = 1 WHERE group_id = ?").run(req.group.id);
  const finalized = tryFinalizeTheme(req.group.id);
  const votes = db.prepare(`
    SELECT COUNT(*) AS n FROM theme_votes v
    JOIN users u ON u.id = v.user_id
    WHERE u.group_id = ?
  `).get(req.group.id).n;
  return res.json({
    registrationClosed: true,
    themeFinalized: finalized || themeIsFinal(req.group.id),
    playerCount: players,
    voteCount: votes,
  });
});

app.get("/api/ideas", loadGroup, (req, res) => {
  const rows = db.prepare(`
    SELECT i.id, i.real_name, i.kind, i.note
    FROM celebration_ideas i
    JOIN users u ON u.id = i.user_id
    WHERE u.group_id = ?
    ORDER BY i.created_at, i.id
  `).all(req.group.id);
  res.json({
    ideas: rows.map((row) => ({
      id: row.id,
      realName: row.real_name,
      kind: row.kind,
      kindLabel: IDEA_KINDS[row.kind] || row.kind,
      note: row.note,
    })),
  });
});

app.post("/api/ideas", loadGroup, requireUser, (req, res) => {
  const kind = String(req.body?.kind || "");
  if (!IDEA_KINDS[kind]) return fail(res, 400, "Pick food, a game, or something to do.");
  const note = cleanText(req.body?.note, { min: 2, max: 2000, label: "Idea" });
  if (note.error) return fail(res, 400, note.error);
  const info = db.prepare(`
    INSERT INTO celebration_ideas (user_id, real_name, kind, note)
    VALUES (?, ?, ?, ?)
  `).run(req.user.id, req.user.real_name, kind, note.text);
  return res.status(201).json({
    idea: {
      id: info.lastInsertRowid,
      realName: req.user.real_name,
      kind,
      kindLabel: IDEA_KINDS[kind],
      note: note.text,
    },
  });
});

app.get(/^\/g\/[a-zA-Z0-9]+\/?$/, (_req, res) => {
  res.sendFile(path.join(root, "client", "index.html"));
});

app.use(express.static(path.join(root, "client")));

const port = Number(config.port) || 3000;
const launchedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (launchedDirectly) {
  app.listen(port, () => {
    console.log(`Family Secret Santa is on http://localhost:${port}`);
  });
}

export default app;

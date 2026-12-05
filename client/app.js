const main = document.querySelector("#main");
const statusLine = document.querySelector("#status-line");
const TOKEN_KEY = "santa-token";
const LAST_HOST_KEY = "santa-last-host";
const MEMBERSHIPS_KEY = "santa-memberships";
const groupMatch = location.pathname.match(/^\/g\/([a-zA-Z0-9]+)\/?$/);

const state = {
  mode: groupMatch ? "family" : "host",
  slug: groupMatch ? groupMatch[1].toLowerCase() : "",
  view: "ticket",
  showProfile: false,
  me: null,
  published: false,
  playerCount: 0,
  voteCount: 0,
  themeFinalized: false,
  registrationClosed: false,
  leaders: [],
  players: [],
  event: { groupName: "Secret Santa", budgetMin: 12, budgetMax: 15, currency: "$", location: "", time: "", partyTheme: "", welcome: "" },
  desk: null,
  hostStep: "home",
  pending: null,
  authMode: "new",
  notice: "",
};

function adminKey(slug = state.slug) {
  return `santa-admin:${slug}`;
}

function familyLink(slug = state.slug) {
  return `${location.origin}/g/${slug}`;
}

function formatBudget(min = state.event.budgetMin, max = state.event.budgetMax, currency = state.event.currency || "$") {
  if (currency.length === 1) return `${currency}${min}–${currency}${max}`;
  return `${min}–${max} ${currency}`;
}

function tokenKey(slug = state.slug) {
  return `santa-token:${slug}`;
}

function token() {
  if (!state.slug) return "";
  return localStorage.getItem(tokenKey()) || "";
}

function memberships() {
  try { return JSON.parse(localStorage.getItem(MEMBERSHIPS_KEY) || "{}"); } catch { return {}; }
}

function rememberMembership() {
  const all = memberships();
  all[state.slug] = state.event.groupName || state.slug;
  localStorage.setItem(MEMBERSHIPS_KEY, JSON.stringify(all));
}

function saveToken(value) {
  localStorage.setItem(tokenKey(), value);
  rememberMembership();
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body) headers["Content-Type"] = "application/json";
  if (state.slug) headers["X-Group"] = state.slug;
  if (options.auth && token()) headers.Authorization = `Bearer ${token()}`;
  if (options.organizer) headers["X-Organizer-Code"] = sessionStorage.getItem(adminKey()) || "";
  const response = await fetch(path, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  Object.entries(attrs).forEach(([key, value]) => {
    if (value == null) return;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2).toLowerCase(), value);
    else node.setAttribute(key, value);
  });
  children.flat().forEach((child) => {
    if (child == null || child === false) return;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  });
  return node;
}

function field(label, input) {
  return el("label", {}, [label, input]);
}

function alertBox(message) {
  if (!message) return null;
  const ok = /saved|on the board|on the wall|on the list|ready|Published|final/i.test(message);
  return el("p", { class: ok ? "note-ok" : "alert", role: ok ? "status" : "alert" }, [message]);
}

function setView(view) {
  state.view = view;
  state.showProfile = false;
  state.notice = "";
  state.confirmPublish = false;
  document.querySelectorAll(".tabs [data-view]").forEach((button) => {
    if (button.dataset.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  render();
}

function moneyRange() {
  return formatBudget();
}

function voteSentence(votes, players) {
  const verb = Number(votes) === 1 ? "has" : "have";
  return `${votes} of ${players} ${verb} voted`;
}

function paintStatus() {
  const event = state.event;
  document.querySelector(".mast h1").textContent = event.groupName || "Secret Santa";
  document.querySelector(".lede").textContent = event.welcome || `Little Gifts, Big Laughs. Budget ${moneyRange()}`;
  const kicker = statusLine.querySelector(".gate-kicker");
  const count = statusLine.querySelector(".gate-count");
  const detail = statusLine.querySelector(".gate-detail");
  const people = state.playerCount === 1 ? "1 person has joined" : `${state.playerCount} people have joined`;
  const names = state.leaders.map((leader) => leader.label);
  if (state.published) {
    kicker.textContent = "Names are out";
    count.textContent = "Log in for your match";
    detail.textContent = names.length ? `The gift theme is ${names.join(" and ")}.` : "Open the Match tab after you log in.";
  } else if (state.themeFinalized) {
    kicker.textContent = "Vote is closed";
    count.textContent = names.join(" and ") || "The theme is in";
    detail.textContent = "Come back and write the gift you want.";
  } else {
    kicker.textContent = "Vote is open";
    count.textContent = people;
    detail.textContent = names.length
      ? `${voteSentence(state.voteCount, state.playerCount)}. Leaning toward ${names.join(" and ")}.`
      : "Join, vote for a gift theme, then write your wish after the organiser closes the vote.";
  }
  const list = statusLine.querySelector(".people");
  if (list) {
    list.replaceChildren(...state.players.map((player) => el("li", {}, [player.realName])));
  }
}

async function refreshStatus() {
  const data = await api("/api/state");
  state.published = data.published;
  state.playerCount = data.playerCount;
  state.voteCount = data.voteCount;
  state.themeFinalized = data.themeFinalized;
  state.registrationClosed = data.registrationClosed;
  state.leaders = data.leaders;
  state.players = data.players || [];
  if (data.event) state.event = data.event;
  paintStatus();
}

function admissionTicket() {
  if (!state.me) return null;
  const event = state.event;
  return el("article", { class: "ticket" }, [
    el("div", { class: "ticket-stub" }, [
      el("p", { class: "ticket-admit" }, ["ADMIT ONE"]),
      el("p", { class: "ticket-person" }, [state.me.realName]),
    ]),
    el("div", { class: "ticket-body" }, [
      el("p", { class: "ticket-kicker" }, ["Party ticket"]),
      el("p", { class: "ticket-title" }, [event.groupName || "Secret Santa"]),
      el("p", {}, [event.time || "Time still to come"]),
      el("p", {}, [event.location || "The organiser will add the place"]),
      event.partyTheme ? el("p", {}, [`Party theme: ${event.partyTheme}`]) : null,
      el("p", {}, [`Gifts ${moneyRange()}`]),
    ]),
  ]);
}

async function loadMe() {
  if (!token()) {
    const legacy = localStorage.getItem(TOKEN_KEY);
    if (legacy && state.slug) {
      try {
        const data = await api("/api/me", { headers: { Authorization: `Bearer ${legacy}` } });
        localStorage.setItem(tokenKey(), legacy);
        localStorage.removeItem(TOKEN_KEY);
        state.me = data.user;
        state.published = data.published;
        return;
      } catch {
        localStorage.removeItem(TOKEN_KEY);
      }
    }
    state.me = null;
    return;
  }
  try {
    const data = await api("/api/me", { auth: true });
    state.me = data.user;
    state.published = data.published;
  } catch {
    localStorage.removeItem(tokenKey());
    state.me = null;
  }
}

function elsewhereNote() {
  const others = Object.entries(memberships()).filter(([slug]) => slug !== state.slug && localStorage.getItem(`santa-token:${slug}`));
  if (!others.length) return null;
  const links = others.flatMap(([slug, name], index) => {
    const link = el("a", { href: `/g/${slug}` }, [name || slug]);
    return index === 0 ? [link] : [", ", link];
  });
  return el("p", { class: "hint" }, [
    "You are still logged in to ",
    ...links,
    `. This page is ${state.event.groupName || "this gathering"}.`,
  ]);
}

function pinField(name, autocomplete) {
  return el("input", {
    name,
    type: "password",
    inputmode: "numeric",
    autocomplete,
    minlength: "4",
    maxlength: "4",
    required: "true",
  });
}

function wishFields(values = {}, locked = false) {
  return [
    field("Real name", el("input", { name: "realName", maxlength: "40", required: "true", value: values.realName || "", disabled: locked ? "true" : null })),
    field("The gift I want", el("textarea", { name: "wishText", maxlength: "280", required: "true", placeholder: "Example: A pair of red fluffy socks, size M, nothing scratchy.", disabled: locked ? "true" : null }, [values.wishText || ""])),
    field("A funny note for your Santa", el("textarea", { name: "message", maxlength: "280", required: "true", placeholder: "Example: If you buy me socks again, I will know it was you.", disabled: locked ? "true" : null }, [values.message || ""])),
  ];
}

function renderEntrance() {
  if (!state.me) {
    const isNew = state.authMode === "new";
    const form = el("form", { class: "stack" }, [
      el("div", { class: "switch" }, [
        el("button", { type: "button", class: "ghost", "aria-pressed": isNew ? "true" : "false", onClick: () => { state.authMode = "new"; render(); } }, ["I'm new"]),
        el("button", { type: "button", class: "ghost", "aria-pressed": isNew ? "false" : "true", onClick: () => { state.authMode = "back"; render(); } }, ["Welcome back"]),
      ]),
      elsewhereNote(),
      alertBox(state.notice),
      field("Username", el("input", { name: "username", autocomplete: "username", maxlength: "20", required: "true", placeholder: "Any username you like" })),
      field("4-digit PIN", pinField("pin", isNew ? "new-password" : "current-password")),
      isNew ? field("Repeat PIN", pinField("pinAgain", "new-password")) : null,
      isNew ? field("Real name", el("input", { name: "realName", maxlength: "40", required: "true", placeholder: "The name your family knows" })) : null,
      el("button", { class: "primary", type: "submit" }, [isNew ? "Join the family" : "Log in"]),
    ]);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      state.notice = "";
      const body = {
        username: form.username.value,
        pin: form.pin.value,
        ...(isNew ? { realName: form.realName.value } : {}),
      };
      if (isNew && form.pin.value !== form.pinAgain.value) {
        state.notice = "The two PINs need to match.";
        render();
        return;
      }
      try {
        const data = await api(isNew ? "/api/register" : "/api/login", {
          method: "POST",
          body: JSON.stringify(body),
        });
        state.me = data.user;
        state.published = data.published;
        await refreshStatus();
        saveToken(data.token);
        render();
      } catch (error) {
        state.notice = error.message;
        render();
      }
    });
    return el("section", { class: "card" }, [
      el("p", { class: "seal" }, [`Gift budget ${moneyRange()}`]),
      el("h2", {}, [isNew ? "Put your name in the hat" : "Come back in"]),
      el("p", { class: "hint" }, [isNew
        ? "Put your real name. Your Secret Santa will see it when the names come out. Your username can be anything you like."
        : "Use the same username and PIN to open your entrance ticket."]),
      form,
    ]);
  }

  if (state.showProfile) return renderProfile();

  const needsGift = state.themeFinalized && !String(state.me.wishText || "").trim() && !state.published;
  const profile = el("button", { class: needsGift ? "primary" : "ghost", type: "button" }, [needsGift ? "Add my gift" : "My profile"]);
  profile.addEventListener("click", () => {
    state.showProfile = true;
    state.notice = "";
    render();
  });
  return el("section", { class: "card" }, [
    el("h2", {}, ["Entrance ticket"]),
    admissionTicket(),
    el("p", { class: "hint" }, [state.themeFinalized
      ? "This ticket is yours. Your gift for Santa lives in My profile."
      : "This ticket is yours. Vote for a theme, then add your gift from My profile."]),
    profile,
    el("button", { class: "ghost", type: "button", onClick: logout }, [`Log out of ${state.event.groupName || "this gathering"}`]),
  ]);
}

function renderProfile() {
  const locked = state.published;
  const wishesOpen = state.themeFinalized;
  const fields = wishesOpen
    ? wishFields(state.me, locked)
    : [field("Real name", el("input", { name: "realName", maxlength: "40", required: "true", value: state.me.realName || "" }))];
  const back = el("button", { class: "ghost", type: "button" }, ["Back to my ticket"]);
  back.addEventListener("click", () => {
    state.showProfile = false;
    state.notice = "";
    render();
  });
  const form = el("form", { class: "stack" }, [
    alertBox(state.notice),
    el("p", { class: "fine" }, [`Username: ${state.me.username}. That one stays as you chose it.`]),
    ...fields,
    el("p", { class: "fine" }, [wishesOpen
      ? "Your real name is what your Secret Santa will see."
      : "Your real name is what your Secret Santa will see. The gift opens here after the theme vote closes."]),
    locked ? null : el("button", { class: "primary", type: "submit" }, [wishesOpen ? "Save my profile" : "Save my name"]),
    back,
    el("button", { class: "ghost", type: "button", onClick: logout }, [`Log out of ${state.event.groupName || "this gathering"}`]),
  ]);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const body = wishesOpen
      ? { realName: form.realName.value, wishText: form.wishText.value, message: form.message.value }
      : { realName: form.realName.value };
    try {
      const data = await api("/api/me", { method: "PATCH", auth: true, body: JSON.stringify(body) });
      state.me = data.user;
      state.notice = "Saved.";
      state.showProfile = false;
      render();
    } catch (error) {
      state.notice = error.message;
      render();
    }
  });
  return el("section", { class: "card" }, [
    el("h2", {}, ["My profile"]),
    el("p", { class: "hint" }, [locked
      ? "The draw is published, so this profile stays as it is."
      : wishesOpen
        ? `Describe the gift for your Santa. The organiser set the budget at ${moneyRange()}.`
        : "You can correct your real name here. The username you joined with stays the same."]),
    form,
  ]);
}

async function logout() {
  try { await api("/api/logout", { method: "POST", auth: true }); } catch { /* already signed out */ }
  localStorage.removeItem(tokenKey());
  state.me = null;
  state.notice = "";
  setView("ticket");
}

async function renderTheme() {
  const data = await api("/api/themes", { auth: Boolean(token()) });
  state.published = data.published;
  state.themeFinalized = data.themeFinalized;
  const leaders = data.leaders || [];
  const bannerText = leaders.length
    ? leaders.map((leader) => leader.label).join(" and ")
    : "No votes yet";
  const progress = `${voteSentence(data.totalVotes, data.playerCount)}.`;
  const detail = data.themeFinalized
    ? `Final. ${leaders.length > 1 ? "It is a tie." : progress}`
    : leaders.length
      ? `${leaders.length > 1 ? "It is a tie so far. " : ""}${progress}`
      : "Be the first to vote.";
  const lockedVote = Boolean(data.myVote) || data.themeFinalized;
  const choices = el("div", { class: "stack choices" }, data.choices.map((choice) => {
    const input = el("input", { type: "radio", name: "theme", value: choice.key });
    if (data.myVote === choice.key || (data.choices.length === 1 && !lockedVote)) input.checked = true;
    if (lockedVote) input.disabled = true;
    return el("label", { class: "choice" }, [
      input,
      el("span", {}, [choice.label]),
      el("span", { class: "votes" }, [String(choice.votes)]),
    ]);
  }));
  const listClosed = data.registrationClosed || data.themeFinalized;
  const suggest = el("form", { class: "stack" }, [
    field("Suggest another theme", el("input", { name: "label", maxlength: "30", placeholder: "Books, socks, mugs…", disabled: listClosed ? "true" : null })),
    listClosed ? null : el("button", { class: "ghost", type: "submit" }, ["Add it to the vote"]),
  ]);
  suggest.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!token()) { state.notice = "Open Entrance ticket and log in before you suggest a theme."; render(); return; }
    try {
      const label = suggest.elements.namedItem("label").value;
      await api("/api/themes/suggestions", { method: "POST", auth: true, body: JSON.stringify({ label }) });
      state.notice = "That theme is on the list. You can only vote once, so pick it before you vote.";
      render();
    } catch (error) {
      state.notice = error.message;
      render();
    }
  });
  const vote = el("button", { class: "primary", type: "button", disabled: lockedVote ? "true" : null }, [
    data.themeFinalized ? "The vote is closed" : data.myVote ? "Your vote is in" : "Cast my one vote",
  ]);
  vote.addEventListener("click", async () => {
    const selected = choices.querySelector("input:checked");
    if (!token()) { state.notice = "Open Entrance ticket and log in before you vote."; render(); return; }
    if (!selected) {
      state.notice = "";
      choices.classList.add("needs-choice");
      if (!choices.querySelector(".choice-error")) {
        choices.prepend(el("p", { class: "alert choice-error" }, ["Pick a theme on this list."]));
      }
      return;
    }
    try {
      await api("/api/themes/vote", { method: "POST", auth: true, body: JSON.stringify({ choiceKey: selected.value }) });
      state.notice = "Vote saved. You can only vote once.";
      await refreshStatus();
      render();
    } catch (error) {
      state.notice = error.message;
      render();
    }
  });
  return el("section", { class: "card" }, [
    el("h2", {}, ["Family theme"]),
    el("div", { class: "banner" }, [el("strong", {}, [bannerText]), el("p", { class: "fine" }, [detail])]),
    el("p", { class: "hint" }, [data.choices.length
      ? `You can only vote once. The organiser can close the vote even if some people have not voted. When the vote closes, the gift form opens. The organiser set the budget at ${moneyRange()}.`
      : "No themes yet. Suggest one below, then everyone can vote on it."]),
    alertBox(state.notice),
    data.choices.length ? choices : null,
    data.choices.length ? vote : null,
    suggest,
  ]);
}

async function renderWall() {
  const data = await api("/api/wall");
  state.published = data.published;
  const notes = data.notes.length
    ? data.notes.map((note) => el("article", { class: "note" }, [
      el("p", { class: "who" }, [
        note.realName ? `${note.realName} ` : "",
        el("span", { class: "username" }, [`@${note.username}`]),
      ]),
      el("p", { class: "message" }, [note.message]),
    ]))
    : [el("p", { class: "hint" }, ["The wall is quiet. Be the first to say what you are waiting for."])];
  const form = el("form", { class: "stack" }, [
    alertBox(state.notice),
    field("What I am looking forward to", el("textarea", {
      name: "lookahead",
      maxlength: "2000",
      required: "true",
      placeholder: "Example: The quiet hour after dinner, when the plates are stacked and we play one more game on the floor.",
    })),
    el("button", { class: "primary", type: "submit" }, ["Pin it on the wall"]),
  ]);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!token()) { state.notice = "Open Entrance ticket and log in before you write on the wall."; render(); return; }
    try {
      const saved = await api("/api/wall/mine", {
        method: "PUT",
        auth: true,
        body: JSON.stringify({ lookahead: form.lookahead.value }),
      });
      state.me = saved.user;
      state.notice = "Your note is on the wall.";
      render();
    } catch (error) {
      state.notice = error.message;
      render();
    }
  });
  return el("section", { class: "card" }, [
    el("h2", {}, ["Looking forward"]),
    el("p", { class: "hint" }, ["Write what you are looking forward to. Add as many notes as you like. This stays open after the vote and after the names come out."]),
    ...notes,
    token() ? form : el("p", { class: "fine" }, ["Log in on Entrance ticket to add yours."]),
  ]);
}

async function renderMatch() {
  if (!token()) {
    return el("section", { class: "card" }, [
      el("h2", {}, ["Your match"]),
      el("p", { class: "hint" }, ["Log in on Entrance ticket. Only you will see the person you are buying for."]),
    ]);
  }
  const data = await api("/api/match", { auth: true });
  if (!data.published || !data.match) {
    return el("section", { class: "card" }, [
      el("h2", {}, ["Your match"]),
      el("p", { class: "hint" }, ["Names are still in the hat. This card fills in after the organizer publishes the draw."]),
    ]);
  }
  const match = data.match;
  return el("section", { class: "card" }, [
    el("p", { class: "seal" }, ["Only you can see this"]),
    el("h2", {}, ["You are buying for"]),
    el("p", { class: "match-name" }, [match.realName]),
    el("p", { class: "wish" }, [match.wishText]),
    el("p", { class: "budget-line" }, [`The organiser set the gift budget at ${formatBudget(match.budgetMin, match.budgetMax, match.currency)}.`]),
    el("p", { class: "message" }, [match.message]),
  ]);
}

async function renderRequest() {
  const board = await api("/api/ideas");
  const cards = board.ideas.length
    ? board.ideas.map((idea) => el("article", { class: "request" }, [
      el("p", { class: "who" }, [`${idea.realName} · ${idea.kindLabel}`]),
      el("p", { class: "why" }, [idea.note]),
    ]))
    : [el("p", { class: "hint" }, ["Nothing here yet. Start with a dish, a game, or a plan for the day."])];
  const kind = el("select", { name: "kind", required: "true" }, [
    el("option", { value: "food" }, ["Food"]),
    el("option", { value: "game" }, ["A game"]),
    el("option", { value: "plan" }, ["Something to do"]),
  ]);
  const form = el("form", { class: "stack" }, [
    alertBox(state.notice),
    field("What kind of idea", kind),
    field("Your idea", el("textarea", { name: "note", maxlength: "2000", required: "true", placeholder: "Example: Pineapple tarts, or one round of charades before dessert." })),
    el("button", { class: "primary", type: "submit" }, ["Share it"]),
  ]);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!token()) { state.notice = "Open Entrance ticket and log in before you add an idea."; render(); return; }
    try {
      await api("/api/ideas", {
        method: "POST",
        auth: true,
        body: JSON.stringify({ kind: form.kind.value, note: form.note.value }),
      });
      state.notice = "Your idea is on the board.";
      render();
    } catch (error) {
      state.notice = error.message;
      render();
    }
  });
  return el("section", { class: "card" }, [
    el("h2", {}, ["Special request"]),
    el("p", { class: "hint" }, ["This stays open for the gathering. Add as many ideas as you like: food, a game, or something to do together. Everyone can read them."]),
    ...cards,
    token() ? form : el("p", { class: "fine" }, ["Log in on Entrance ticket to add an idea."]),
  ]);
}

function gatheringBody(form) {
  return {
    groupName: form.groupName.value,
    welcome: form.welcome.value,
    currency: form.currency.value,
    budgetMin: form.budgetMin.value,
    budgetMax: form.budgetMax.value,
    starterThemes: form.starterThemes.value,
    location: form.location.value,
    time: form.time.value,
    partyTheme: form.partyTheme.value,
  };
}

const THEME_SUGGESTIONS = [
  "Article of clothing",
  "A snack",
  "A household product",
  "A health related product",
  "Books",
  "Socks",
  "Mugs",
  "Toys",
  "Stationery",
  "A treat",
];

function themePicker(initial = "") {
  const selected = String(initial).split("\n").map((line) => line.trim()).filter(Boolean);
  let highlighted = 0;
  const chips = el("div", { class: "chips" });
  const input = el("input", {
    name: "themeDraft",
    autocomplete: "off",
    maxlength: "30",
    placeholder: "Type a theme, then press Enter",
  });
  const menu = el("div", { class: "suggest", role: "listbox" });
  menu.hidden = true;
  const hidden = el("input", { type: "hidden", name: "starterThemes" });
  const entry = el("div", { class: "theme-entry" }, [input, menu]);

  function sync() {
    hidden.value = selected.join("\n");
    chips.replaceChildren(...selected.map((label) => {
      const remove = el("button", { type: "button", class: "chip-x", "aria-label": `Remove ${label}` }, ["×"]);
      remove.addEventListener("click", () => {
        const index = selected.findIndex((item) => item.toLowerCase() === label.toLowerCase());
        if (index >= 0) selected.splice(index, 1);
        sync();
        paintMenu();
      });
      return el("span", { class: "chip" }, [label, remove]);
    }));
  }

  function matches() {
    const query = input.value.trim().toLowerCase();
    if (!query) return [];
    return THEME_SUGGESTIONS.filter((item) => {
      const label = item.toLowerCase();
      const words = label.split(/\s+/);
      const hit = label.startsWith(query) || words.some((word) => word.startsWith(query));
      return hit && !selected.some((chosen) => chosen.toLowerCase() === label);
    });
  }

  function paintMenu() {
    const items = matches();
    if (!items.length) {
      menu.hidden = true;
      menu.replaceChildren();
      highlighted = 0;
      return;
    }
    if (highlighted >= items.length) highlighted = 0;
    menu.hidden = false;
    menu.replaceChildren(...items.map((label, index) => {
      const button = el("button", {
        type: "button",
        class: "suggest-item",
        role: "option",
        "aria-selected": index === highlighted ? "true" : "false",
      }, [label]);
      button.addEventListener("mousedown", (event) => {
        event.preventDefault();
        add(label);
      });
      return button;
    }));
  }

  function add(label) {
    const text = String(label || "").trim().replace(/\s+/g, " ");
    if (text.length < 2 || text.length > 30) return;
    if (!selected.some((item) => item.toLowerCase() === text.toLowerCase())) selected.push(text);
    input.value = "";
    sync();
    paintMenu();
    input.focus();
  }

  input.addEventListener("input", () => {
    highlighted = 0;
    paintMenu();
  });
  input.addEventListener("keydown", (event) => {
    const items = matches();
    if (event.key === "ArrowDown" && items.length) {
      event.preventDefault();
      highlighted = (highlighted + 1) % items.length;
      paintMenu();
    } else if (event.key === "ArrowUp" && items.length) {
      event.preventDefault();
      highlighted = (highlighted - 1 + items.length) % items.length;
      paintMenu();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (items.length) add(items[highlighted]);
      else add(input.value);
    } else if (event.key === "Escape") {
      menu.hidden = true;
    }
  });
  input.addEventListener("blur", () => {
    menu.hidden = true;
  });
  sync();
  return el("label", {}, [
    "Gift themes",
    el("span", { class: "fine" }, ["Type to see suggestions, then press Enter. Your own wording works too. Leave this empty if the group should invent the themes."]),
    el("div", { class: "theme-picker" }, [chips, entry, hidden]),
  ]);
}

function gatheringFields(values = {}) {
  return [
    field("Group name", el("input", { name: "groupName", maxlength: "40", required: "true", value: values.groupName || "", placeholder: "The Tan Christmas" })),
    field("Welcome line", el("input", { name: "welcome", maxlength: "120", value: values.welcome || "", placeholder: "Little gifts, big laughs." })),
    field("Currency", el("input", { name: "currency", maxlength: "8", required: "true", value: values.currency || "$", placeholder: "$ or USD" })),
    field("Lowest gift amount", el("input", { name: "budgetMin", type: "number", step: "1", required: "true", value: values.budgetMin ?? "12" })),
    field("Highest gift amount", el("input", { name: "budgetMax", type: "number", step: "1", required: "true", value: values.budgetMax ?? "15" })),
    themePicker(values.starterThemes || ""),
    field("Party location", el("input", { name: "location", maxlength: "120", value: values.location || "", placeholder: "Auntie's flat, Block 12" })),
    field("Party time", el("input", { name: "time", maxlength: "80", value: values.time || "", placeholder: "Saturday 20 Dec, 6pm" })),
    field("Party theme", el("input", { name: "partyTheme", maxlength: "80", value: values.partyTheme || "", placeholder: "Ugly sweaters" })),
  ];
}

function hostedGatherings() {
  try { return JSON.parse(localStorage.getItem("santa-hosted") || "[]"); } catch { return []; }
}

function gatheringList(onPick) {
  const saved = hostedGatherings();
  if (!saved.length) return null;
  const buttons = saved.map((item) => {
    const known = Boolean(sessionStorage.getItem(adminKey(item.slug)));
    const button = el("button", { class: "ghost", type: "button" }, [
      known ? `${item.name || item.slug} — PIN saved on this browser` : (item.name || item.slug),
    ]);
    button.addEventListener("click", () => onPick(item));
    return button;
  });
  return el("div", { class: "stack" }, [
    el("p", { class: "fine" }, ["Your gatherings."]),
    ...buttons,
  ]);
}

function rememberGathering(slug, adminCode) {
  state.slug = slug;
  sessionStorage.setItem(adminKey(slug), adminCode);
  sessionStorage.setItem(LAST_HOST_KEY, slug);
  const saved = hostedGatherings();
  const next = [{ slug, name: state.event.groupName || slug }, ...saved.filter((item) => item.slug !== slug)].slice(0, 8);
  localStorage.setItem("santa-hosted", JSON.stringify(next));
}

function pendingGathering() {
  if (state.pending?.setupToken) return state.pending;
  try {
    const saved = JSON.parse(sessionStorage.getItem("santa-pending") || "null");
    if (saved?.slug && saved?.setupToken) {
      state.pending = saved;
      return saved;
    }
  } catch { /* ignore a bad saved draft */ }
  return null;
}

function homeCard(title, hint, label, onClick) {
  const button = el("button", { class: "primary", type: "button" }, [label]);
  button.addEventListener("click", onClick);
  return el("section", { class: "card" }, [
    el("h2", {}, [title]),
    el("p", { class: "hint" }, [hint]),
    button,
  ]);
}

async function renderHost() {
  const gate = document.querySelector(".gate");
  if (gate) gate.hidden = true;
  const ready = Boolean(state.slug && sessionStorage.getItem(adminKey()))
    && !["switch", "open", "create", "created"].includes(state.hostStep);
  const pending = pendingGathering();
  if (!ready && pending && state.hostStep === "home") state.hostStep = "created";
  document.querySelector(".mast h1").textContent = ready
    ? (state.desk?.event?.groupName || state.event.groupName || "Christmas Draw")
    : "Christmas Draw";
  document.querySelector(".lede").textContent = ready
    ? "Send the family their link. This page stays with you."
    : "A Secret Santa draw, and the invitation to the party.";

  if (!ready) {
    if (state.hostStep === "create") {
      const back = el("button", { class: "ghost", type: "button" }, ["Back"]);
      back.addEventListener("click", () => { state.hostStep = "home"; state.notice = ""; render(); });
      const create = el("form", { class: "stack" }, [
        alertBox(state.notice),
        ...gatheringFields(),
        el("button", { class: "primary", type: "submit" }, ["Create the group"]),
      ]);
      create.addEventListener("submit", async (event) => {
        event.preventDefault();
        try {
          const data = await api("/api/host/groups", { method: "POST", body: JSON.stringify(gatheringBody(create)) });
          state.pending = { slug: data.slug, setupToken: data.setupToken, groupName: data.event.groupName };
          state.event = data.event;
          sessionStorage.setItem("santa-pending", JSON.stringify(state.pending));
          state.hostStep = "created";
          state.notice = "";
          render();
        } catch (error) {
          state.notice = error.message;
          render();
        }
      });
      return el("section", { class: "card" }, [
        el("h2", {}, ["Create a Group"]),
        el("p", { class: "hint" }, ["The group name becomes the title. The budget, gift themes, place, time, and party theme travel with the link."]),
        create,
        back,
      ]);
    }

    if (state.hostStep === "created" && pending) {
      const pinForm = el("form", { class: "stack" }, [
        alertBox(state.notice),
        field("Gathering code", el("input", { readonly: "true", value: pending.slug })),
        field("Create a 4-digit admin PIN", pinField("pin", "new-password")),
        field("Repeat the admin PIN", pinField("pinAgain", "new-password")),
        el("button", { class: "primary", type: "submit" }, ["Save and show the family link"]),
      ]);
      pinForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (pinForm.pin.value !== pinForm.pinAgain.value) {
          state.notice = "The two PINs need to match.";
          render();
          return;
        }
        try {
          await api("/api/host/pin", {
            method: "POST",
            body: JSON.stringify({ slug: pending.slug, setupToken: pending.setupToken, pin: pinForm.pin.value }),
          });
          state.event = { ...state.event, groupName: pending.groupName };
          rememberGathering(pending.slug, pinForm.pin.value);
          sessionStorage.removeItem("santa-pending");
          state.pending = null;
          state.hostStep = "home";
          state.notice = "Ready. Send this link to the family.";
          render();
        } catch (error) {
          state.notice = error.message;
          render();
        }
      });
      return el("section", { class: "card" }, [
        el("p", { class: "created-kicker" }, ["Group created"]),
        el("h2", {}, [pending.groupName || "Your group"]),
        el("p", { class: "hint" }, ["Save two things before you send the invitation. The gathering code opens this group again. The admin PIN is how you run it."]),
        pinForm,
      ]);
    }

    if (state.hostStep === "open" || state.hostStep === "switch") {
      const knownPin = Boolean(state.slug && sessionStorage.getItem(adminKey()));
      const back = el("button", { class: "ghost", type: "button" }, [knownPin ? "Back to this gathering" : "Back"]);
      back.addEventListener("click", () => {
        state.hostStep = "home";
        state.notice = "";
        if (!sessionStorage.getItem(adminKey())) state.slug = "";
        render();
      });
      const codeKnown = Boolean(state.slug);
      const reopen = el("form", { class: "stack" }, [
        alertBox(state.notice),
        field("Gathering code", el("input", {
          name: "slug",
          maxlength: "12",
          required: "true",
          value: state.slug || "",
          placeholder: "abc123",
          readonly: codeKnown ? "true" : null,
        })),
        field("Admin PIN", el("input", {
          name: "code",
          type: "password",
          inputmode: "numeric",
          required: "true",
          autocomplete: "current-password",
          placeholder: "Admin PIN",
        })),
        el("button", { class: "primary", type: "submit" }, ["Open this gathering"]),
      ]);
      reopen.addEventListener("submit", async (event) => {
        event.preventDefault();
        const slug = reopen.slug.value.trim().toLowerCase();
        const pin = reopen.code.value.trim();
        state.slug = slug;
        sessionStorage.setItem(adminKey(slug), pin);
        try {
          state.desk = await api("/api/organizer", { organizer: true });
          state.event = state.desk.event;
          state.notice = "";
          state.hostStep = "home";
          rememberGathering(slug, pin);
          render();
        } catch (error) {
          sessionStorage.removeItem(adminKey(slug));
          state.notice = error.message;
          render();
        }
      });
      const list = gatheringList(async (item) => {
        const pin = sessionStorage.getItem(adminKey(item.slug));
        if (!pin) {
          state.slug = item.slug;
          state.hostStep = "open";
          state.notice = `Type the admin PIN for ${item.name || item.slug}. The code is filled in.`;
          render();
          return;
        }
        state.slug = item.slug;
        try {
          state.desk = await api("/api/organizer", { organizer: true });
          state.event = state.desk.event;
          state.hostStep = "home";
          state.notice = `Opened ${state.event.groupName || item.name}. This browser already had the PIN.`;
          rememberGathering(item.slug, pin);
          render();
        } catch (error) {
          sessionStorage.removeItem(adminKey(item.slug));
          state.notice = error.message;
          render();
        }
      });
      const create = el("button", { class: "ghost", type: "button" }, ["Create a Group"]);
      create.addEventListener("click", () => { state.hostStep = "create"; state.notice = ""; render(); });
      return el("section", { class: "card" }, [
        el("h2", {}, [state.hostStep === "switch" ? "Switch gathering" : "Open an existing gathering"]),
        el("p", { class: "hint" }, [knownPin
          ? "Pick a gathering. When this browser already has the PIN, one click opens it."
          : codeKnown
            ? "The gathering code is filled in. Type the admin PIN."
            : "Use the gathering code and the 4-digit admin PIN you saved."]),
        knownPin ? null : reopen,
        list,
        state.hostStep === "switch" ? create : null,
        back,
      ]);
    }

    return el("div", { class: "stack" }, [
      homeCard(
        "Create a Group",
        "Name the group, set the budget, themes, and the party. Then you get a link to send.",
        "Create a Group",
        () => { state.hostStep = "create"; state.notice = ""; render(); },
      ),
      homeCard(
        "Open an existing gathering",
        "Come back with the gathering code and the admin PIN you saved.",
        "Open an existing gathering",
        () => { state.hostStep = "open"; state.slug = ""; state.notice = ""; render(); },
      ),
    ]);
  }

  let desk = state.desk;
  try {
    desk = await api("/api/organizer", { organizer: true });
    state.desk = desk;
    state.event = desk.event;
    if (gate) gate.hidden = false;
  } catch (error) {
    state.notice = error.message;
    state.slug = "";
    return renderHost();
  }
  try {
    await refreshStatus();
  } catch {
    state.playerCount = desk.players.length;
    state.voteCount = desk.voteCount;
    state.themeFinalized = desk.themeFinalized;
    state.registrationClosed = desk.registrationClosed;
    state.published = desk.published;
    state.event = desk.event;
    paintStatus();
  }
  const link = el("input", { readonly: "true", value: familyLink(desk.slug) });
  const pairings = desk.pairings.length
    ? desk.pairings.map((pair) => el("p", { class: "pair" }, [`${pair.giver} buys for ${pair.receiver}${pair.wishText ? ` — ${pair.wishText}` : ""}`]))
    : [el("p", { class: "hint" }, ["No draw yet. Draw the names after the vote is closed and every wish is written."])];
  const players = el("p", { class: "fine" }, [
    desk.players.length
      ? `Joined: ${desk.players.map((player) => `${player.realName}${player.hasVoted ? "" : " (has not voted)"}${player.hasWish ? "" : " (no wish yet)"}`).join(", ")}.`
      : "Nobody has joined yet.",
  ]);
  const closeRegistration = el("button", { class: "ghost", type: "button" }, ["Everyone has registered"]);
  closeRegistration.addEventListener("click", async () => {
    try {
      const result = await api("/api/organizer/close-registration", { method: "POST", organizer: true });
      state.notice = result.themeFinalized
        ? "Registration is closed and the theme is final. The family can write their wishes."
        : `Registration is closed. ${result.voteCount} of ${result.playerCount} have voted.`;
      render();
    } catch (error) {
      state.notice = error.message;
      render();
    }
  });
  const closeVote = el("button", { class: "ghost", type: "button" }, ["Close the vote"]);
  closeVote.addEventListener("click", async () => {
    try {
      const result = await api("/api/organizer/close-vote", { method: "POST", organizer: true });
      state.notice = `The vote is closed with ${voteSentence(result.voteCount, result.playerCount)}. The family can write their wishes.`;
      render();
    } catch (error) {
      state.notice = error.message;
      render();
    }
  });
  const shuffle = el("button", { class: "primary", type: "button" }, ["Draw the names"]);
  shuffle.addEventListener("click", async () => {
    try {
      await api("/api/organizer/shuffle", { method: "POST", organizer: true });
      state.notice = "The names are drawn privately. Publish when the pairs look right. The family cannot see them yet.";
      render();
    } catch (error) {
      state.notice = error.message;
      render();
    }
  });
  const eventForm = el("form", { class: "stack" }, [
    ...gatheringFields({ ...desk.event, starterThemes: desk.starterThemes }),
    el("button", { class: "primary", type: "submit" }, ["Save changes"]),
  ]);
  eventForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const saved = await api("/api/organizer/event", {
        method: "PUT",
        organizer: true,
        body: JSON.stringify(gatheringBody(eventForm)),
      });
      state.event = saved.event;
      state.notice = "Saved. The family link still works.";
      render();
    } catch (error) {
      state.notice = error.message;
      render();
    }
  });
  const publish = el("button", { class: "ghost", type: "button" }, ["Publish to the family"]);
  publish.addEventListener("click", async () => {
    if (!state.confirmPublish) {
      state.confirmPublish = true;
      state.notice = "Press publish once more. Wishes lock, and each person can see their own match.";
      render();
      return;
    }
    try {
      await api("/api/organizer/publish", { method: "POST", organizer: true });
      state.notice = "Published. The family can log in for their match.";
      render();
    } catch (error) {
      state.notice = error.message;
      render();
    }
  });
  const fresh = el("button", { class: "ghost", type: "button" }, ["Switch gathering"]);
  fresh.addEventListener("click", () => {
    state.hostStep = "switch";
    state.notice = "";
    render();
  });
  return el("div", { class: "stack" }, [
    el("section", { class: "card" }, [
      el("h2", {}, ["Family link"]),
      el("p", { class: "hint" }, ["Send this link to the group. It opens their draw, with your title, budget, themes, and party details."]),
      alertBox(state.notice),
      field("Link to send", link),
      el("p", { class: "fine" }, [`Gathering code: ${desk.slug}`]),
      players,
      desk.themeFinalized ? el("p", { class: "budget-line" }, ["The theme is final. Wishes can be written."]) : null,
      desk.registrationClosed && !desk.themeFinalized ? el("p", { class: "fine" }, [`Registration is closed. ${voteSentence(desk.voteCount, desk.players.length)}.`]) : null,
      desk.published ? el("p", { class: "budget-line" }, ["This draw is published."]) : null,
      ...pairings,
      desk.published ? null : el("p", { class: "hint" }, ["Close the vote when you are ready, even if some people have not voted. Draw the names privately pairs each person with someone else. Nobody is paired with themselves. The family sees a match only after you publish."]),
      desk.published ? null : el("div", { class: "row" }, [
        desk.registrationClosed ? null : closeRegistration,
        desk.themeFinalized ? null : closeVote,
        shuffle,
        publish,
      ]),
      fresh,
    ]),
    el("section", { class: "card" }, [
      el("h2", {}, ["Gathering settings"]),
      eventForm,
    ]),
  ]);
}

const views = {
  ticket: renderEntrance,
  wish: renderEntrance,
  theme: renderTheme,
  wall: renderWall,
  match: renderMatch,
  request: renderRequest,
};

let renderTicket = 0;
let shownView = "";

const viewTitles = {
  ticket: "Entrance ticket",
  theme: "Family theme",
  wall: "Looking forward",
  match: "Your match",
  request: "Special request",
};

async function render() {
  const ticket = ++renderTicket;
  const switching = state.mode === "family" && state.view !== shownView;
  document.querySelector(".app")?.classList.toggle("is-host", state.mode === "host");
  const tabs = document.querySelector(".tabs");
  const organizer = document.querySelector(".organizer-link");
  if (tabs) tabs.hidden = state.mode === "host";
  if (organizer) organizer.hidden = true;
  if (state.mode === "family") paintStatus();
  if (switching) {
    shownView = state.view;
    main.replaceChildren(el("section", { class: "card" }, [
      el("h2", {}, [viewTitles[state.view] || "Entrance ticket"]),
    ]));
    document.querySelector("#main .card")?.scrollIntoView({ block: "start" });
  }
  const next = state.mode === "host" ? await renderHost() : await (views[state.view] || renderEntrance)();
  if (ticket !== renderTicket) return;
  main.replaceChildren(next);
}

document.querySelectorAll("[data-view]").forEach((button) => {
  button.addEventListener("click", () => setView(button.dataset.view));
});

if (state.mode === "host") {
  const last = sessionStorage.getItem(LAST_HOST_KEY);
  if (last && sessionStorage.getItem(adminKey(last))) state.slug = last;
}

if (state.mode === "family") {
  await loadMe();
  try { await refreshStatus(); } catch (error) {
    state.notice = error.message;
  }
}
await render();

if (state.mode === "family") {
  setInterval(async () => {
    try {
      await refreshStatus();
      const typing = ["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName);
      if (!typing && ["wall", "match", "theme", "request"].includes(state.view)) await render();
    } catch { /* leave the page as it is */ }
  }, 8000);
}

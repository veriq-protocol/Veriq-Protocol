// Rewrites the contributor list between the markers in README.md from the commit authors on the
// default branch (the commits API, which is always current; the contributors API can lag by hours):
// Co-authors first, then bots, then people. Runs in GitHub Actions (.github/workflows/contributors.yml),
// which commits the change as github-actions[bot]. Needs GITHUB_REPOSITORY and GITHUB_TOKEN.
import { readFileSync, writeFileSync } from "node:fs";

const README = new URL("../README.md", import.meta.url);
const START = "<!-- contributors:start -->";
const END = "<!-- contributors:end -->";
const COAUTHORS = new Set(["claude"]);
const PER_ROW = 6;

const repo = process.env.GITHUB_REPOSITORY;
if (!repo) throw new Error("GITHUB_REPOSITORY is not set");

const headers = {
  accept: "application/vnd.github+json",
  "user-agent": "veriq-contributors",
  ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
};

// One entry per GitHub account that authored a commit, with its number of commits.
const byLogin = new Map();
for (let page = 1; page <= 50; page++) {
  const res = await fetch(`https://api.github.com/repos/${repo}/commits?per_page=100&page=${page}`, { headers });
  if (!res.ok) throw new Error(`GitHub API answered ${res.status}: ${await res.text()}`);
  const commits = await res.json();
  for (const { author } of commits) {
    if (!author?.login) continue; // commits whose email is not linked to an account
    const entry = byLogin.get(author.login) ?? { ...author, contributions: 0 };
    entry.contributions++;
    byLogin.set(author.login, entry);
  }
  if (commits.length < 100) break;
}
const list = [...byLogin.values()];
if (list.length === 0) {
  console.log("No contributors returned; README left unchanged");
  process.exit(0);
}

const role = (c) => (COAUTHORS.has(c.login) ? "Co-author" : c.type === "Bot" ? "Bot" : "Maintainer");
const rank = { "Co-author": 0, Bot: 1, Maintainer: 2 };
const sorted = [...list].sort((a, b) => rank[role(a)] - rank[role(b)] || b.contributions - a.contributions);

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const avatar = (url) => `${url}${url.includes("?") ? "&" : "?"}s=96`;
// No commit counts: the list changes only when someone new contributes.
const cell = (c) =>
  `    <td align="center" width="128"><a href="${esc(c.html_url)}"><img src="${esc(avatar(c.avatar_url))}" width="64" alt="${esc(c.login)}"><br><sub><b>${esc(c.login)}</b></sub></a><br><sub>${role(c)}</sub></td>`;

const rows = [];
for (let i = 0; i < sorted.length; i += PER_ROW) rows.push(`  <tr>\n${sorted.slice(i, i + PER_ROW).map(cell).join("\n")}\n  </tr>`);
const block = `${START}\n<table>\n${rows.join("\n")}\n</table>\n${END}`;

const text = readFileSync(README, "utf8");
const from = text.indexOf(START);
const to = text.indexOf(END);
if (from < 0 || to < from) throw new Error("Contributor markers not found in README.md");
const next = text.slice(0, from) + block + text.slice(to + END.length);
if (next === text) console.log("Contributors unchanged");
else {
  writeFileSync(README, next);
  console.log(`Contributors updated: ${sorted.map((c) => c.login).join(", ")}`);
}

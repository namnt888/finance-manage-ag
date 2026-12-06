/** Purpose: Build and synchronize Obsidian resource notes; Owns: GitHub note create/delete outcomes.
 * Dependencies: obsidian_templates.mjs, injected credentials and fetch; Invariants: no ledger SQL or raw upstream error bodies.
 */
export { slugify, buildObsidianNote } from "./obsidian_templates.mjs";
import { PublicError } from "./core/errors.mjs";

const DEFAULT_GITHUB_BRANCH = "main";
const ALLOWED_GITHUB_REPO = "namnt888/finance-manage-ag";

function encodeBase64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function syncObsidianNoteToGitHub(settings, note, { fetchImpl = fetch } = {}) {
  if (!note) return { status: "skipped", reason: "not_applicable" };
  const token = settings?.token;
  if (!token) {
    return { status: "skipped", path: note.path, reason: "FINANCE_GITHUB_TOKEN not configured" };
  }
  const repo = String(settings?.repo || "").trim();
  if (repo !== ALLOWED_GITHUB_REPO) throw new Error(repo ? "GITHUB_REPO is not the allowed Finance OS repository" : "GITHUB_REPO not configured");
  const branch = settings?.branch || DEFAULT_GITHUB_BRANCH;
  const apiUrl = `https://api.github.com/repos/${repo}/contents/${note.path}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "finance-manage-ag-bridge",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  try {
    let existingSha;
    const getResp = await fetchImpl(`${apiUrl}?ref=${encodeURIComponent(branch)}`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (getResp.status === 200) {
      const existing = await getResp.json();
      if (Number(existing?.size || 0) > 0) {
        return { status: "skipped", path: note.path, reason: "file_already_exists", html_url: existing?.html_url || null };
      }
      existingSha = existing?.sha;
    } else if (getResp.status !== 404) {
      return { status: "error", path: note.path, error: `GitHub GET ${getResp.status}` };
    }
    const putResp = await fetchImpl(apiUrl, {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: `chore(obsidian): add ${note.path} via Finance MCP`,
        content: encodeBase64Utf8(note.content),
        branch,
        ...(existingSha ? { sha: existingSha } : {}),
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!putResp.ok) return { status: "error", path: note.path, error: `GitHub PUT ${putResp.status}` };
    const created = await putResp.json();
    return {
      status: "committed",
      path: note.path,
      branch,
      commit_sha: created?.commit?.sha || null,
      html_url: created?.content?.html_url || null,
    };
  } catch (error) {
    return {
      status: "error",
      path: note.path,
      error: error?.name === "TimeoutError" || error?.name === "AbortError" ? "GitHub request timed out" : "GitHub request failed",
    };
  }
}

export function previewObsidianMarkdownUpsert({ filePath, content, commitMessage, existingSha = null, existingContent = null }) {
    const path = validateObsidianMarkdownPath(filePath);
    const nextContent = String(content ?? "");
    if (!nextContent.trim()) throw new PublicError("Markdown content is required");
    const message = String(commitMessage || `docs(obsidian): upsert ${path} via MCP`).trim()
      || `docs(obsidian): upsert ${path} via MCP`;
    return {
      status: "confirmation_required",
      file_path: path,
      commit_message: message,
      action: existingSha ? "update" : "create",
      preview: {
        existing_sha: existingSha,
        existing_content: existingContent,
        next_content: nextContent,
      },
    };
  }

export function validateObsidianMarkdownPath(filePath) {
    const path = String(filePath || "").trim();
    const segments = path.split("/");
    if (!path || path.startsWith("/") || /[\\\u0000-\u001f\u007f%?#]/.test(path)
      || segments.some((segment) => !segment || segment === "." || segment === "..")) {
      throw new PublicError("file_path must be a relative vault Markdown path");
    }
    if (!/\.md$/i.test(path)) throw new PublicError("file_path must end with .md");
    if (!/^(?:accounts\/(?:cards|banks|yield-pockets)|people|shops|dashboards)\/.+\.md$/i.test(path)) {
      throw new PublicError("file_path is outside the allowed Obsidian vault directories");
    }
    return path;
  }

export async function upsertObsidianMarkdownPage(settings, input, { fetchImpl = fetch } = {}) {
    const filePath = validateObsidianMarkdownPath(input?.file_path);
    const token = settings?.token;
    if (!token) throw new PublicError("FINANCE_GITHUB_TOKEN not configured");
    const repo = String(settings?.repo || "").trim();
    if (repo !== ALLOWED_GITHUB_REPO) throw new PublicError(repo ? "GITHUB_REPO is not the allowed Finance OS repository" : "GITHUB_REPO not configured");
    const branch = settings?.branch || DEFAULT_GITHUB_BRANCH;
    const apiUrl = `https://api.github.com/repos/${repo}/contents/${filePath.split("/").map(encodeURIComponent).join("/")}`;
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "finance-manage-ag-bridge",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    let getResp;
    try {
      getResp = await fetchImpl(`${apiUrl}?ref=${encodeURIComponent(branch)}`, {
        method: "GET", headers, signal: AbortSignal.timeout(8000),
      });
    } catch { throw new PublicError("GitHub GET request failed or timed out"); }
    let existingSha = null;
    let existingContent = null;
    if (getResp.status === 200) {
      let existing;
      try { existing = await getResp.json(); }
      catch { throw new PublicError("GitHub GET returned an invalid response"); }
      existingSha = existing?.sha || null;
      if (!existingSha) throw new PublicError("GitHub GET returned a file without a SHA");
      if (typeof existing?.content === "string") {
        try {
          const bytes = atob(existing.content.replace(/\n/g, ""));
          existingContent = new TextDecoder().decode(Uint8Array.from(bytes, (char) => char.charCodeAt(0)));
        } catch { existingContent = null; }
      }
    } else if (getResp.status !== 404) {
      throw new PublicError(`GitHub GET ${getResp.status}`);
    }
    const preview = previewObsidianMarkdownUpsert({
      filePath,
      content: input?.content,
      commitMessage: input?.commit_message,
      existingSha,
      existingContent,
    });
    const nextContentHash = await sha256Hex(preview.preview.next_content);
    const binding = {
      existing_sha: existingSha,
      next_content_sha256: nextContentHash,
      commit_message: preview.commit_message,
    };
    if (input?.confirm !== true) return { ...preview, preview_binding: binding };
    if (input.preview_existing_sha !== existingSha
      || input.preview_content_sha256 !== nextContentHash
      || input.preview_commit_message !== preview.commit_message) {
      throw new PublicError("Obsidian preview changed; review a new preview before confirm");
    }
    const putBody = {
      message: preview.commit_message,
      content: encodeBase64Utf8(preview.preview.next_content),
      branch,
      ...(existingSha ? { sha: existingSha } : {}),
    };
    let putResp;
    try {
      putResp = await fetchImpl(apiUrl, {
        method: "PUT", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(putBody), signal: AbortSignal.timeout(10000),
      });
    } catch { throw new PublicError("GitHub PUT outcome unknown; check the file before retrying"); }
    if (!putResp.ok) throw new PublicError(`GitHub PUT ${putResp.status}`);
    let created;
    try { created = await putResp.json(); }
    catch { throw new PublicError("GitHub PUT outcome unknown; check the file before retrying"); }
    return {
      status: "committed",
      file_path: filePath,
      branch,
      commit_sha: created?.commit?.sha || null,
      html_url: created?.content?.html_url || null,
    };
}

export async function deleteObsidianNoteFromGitHub(settings, path, { fetchImpl = fetch } = {}) {
  if (!path) return { status: "skipped", reason: "not_applicable" };
  const token = settings?.token;
  if (!token) {
    return { status: "skipped", path, reason: "FINANCE_GITHUB_TOKEN not configured" };
  }
  const repo = String(settings?.repo || "").trim();
  if (repo !== ALLOWED_GITHUB_REPO) return { status: "error", path, error: repo ? "GITHUB_REPO is not the allowed Finance OS repository" : "GITHUB_REPO not configured" };
  const branch = settings?.branch || DEFAULT_GITHUB_BRANCH;
  const apiUrl = `https://api.github.com/repos/${repo}/contents/${path}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "finance-manage-ag-bridge",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  try {
    const getResp = await fetchImpl(`${apiUrl}?ref=${encodeURIComponent(branch)}`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (getResp.status === 404) {
      return { status: "skipped", path, reason: "file_not_found" };
    }
    if (!getResp.ok) {
      return { status: "error", path, error: `GitHub GET ${getResp.status}` };
    }
    const existing = await getResp.json();
    const delResp = await fetchImpl(apiUrl, {
      method: "DELETE",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: `chore(obsidian): remove ${path} via Finance MCP`,
        sha: existing.sha,
        branch,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!delResp.ok) {
      return { status: "error", path, error: `GitHub DELETE ${delResp.status}` };
    }
    const deleted = await delResp.json();
    return {
      status: "deleted",
      path,
      branch,
      commit_sha: deleted?.commit?.sha || null,
    };
  } catch (error) {
    return {
      status: "error",
      path,
      error: error?.name === "TimeoutError" || error?.name === "AbortError" ? "GitHub request timed out" : "GitHub request failed",
    };
  }
}

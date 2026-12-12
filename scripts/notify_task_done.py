#!/usr/bin/env python3
"""Send a concise local-task completion notification to Discord #local-tasks webhook and/or Bridge /api/notify/local-task.

Reads credentials from environment variables or .env.local (never prints secrets).
"""
from __future__ import annotations

import argparse
import datetime
import json
import os
import pathlib
import sys
import time
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_BRIDGE_URL = "https://finance-manage-ag-bridge.namnt05.workers.dev"

STATUS_STYLES = {
    "done": ("✅", 0x22C55E),
    "ok": ("✅", 0x22C55E),
    "success": ("✅", 0x22C55E),
    "passed": ("✅", 0x22C55E),
    "completed": ("✅", 0x22C55E),
    "failed": ("❌", 0xEF4444),
    "fail": ("❌", 0xEF4444),
    "error": ("❌", 0xEF4444),
    "aborted": ("❌", 0xEF4444),
    "warn": ("⚠️", 0xF59E0B),
    "warning": ("⚠️", 0xF59E0B),
    "partial": ("⚠️", 0xF59E0B),
}


def load_env_file(env_path: pathlib.Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not env_path.is_file():
        return values
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
            val = val[1:-1]
        if key:
            values[key] = val
    return values


def resolve_env(file_env: dict[str, str], key: str, default: str = "") -> str:
    val = os.environ.get(key)
    if val is not None and val.strip():
        return val.strip()
    return file_env.get(key, default).strip()


def _sanitize_commit_url(raw_url: str) -> str:
    url = (raw_url or "").strip()
    if not url:
        return ""
    if url.startswith("https://") or url.startswith("http://"):
        return url[:500]
    return ""


def _commit_link_label(commit_url: str) -> str:
    tail = commit_url.rstrip("/").rsplit("/", 1)[-1]
    if 7 <= len(tail) <= 40 and all(c in "0123456789abcdefABCDEF" for c in tail):
        return f"🔗 `{tail[:7]}`"
    return "🔗 Xem commit"


def build_discord_payload(
    agent: str,
    title: str,
    status: str,
    duration: str,
    detail: str,
    commit_url: str = "",
    channel_tag: str = "",
) -> dict:
    norm_status = (status or "done").strip().lower() or "done"
    icon, color = STATUS_STYLES.get(norm_status, ("ℹ️", 0x3B82F6))
    clean_commit_url = _sanitize_commit_url(commit_url)
    clean_channel_tag = (channel_tag or "").strip().lower()

    fields = [
        {"name": "Agent", "value": agent, "inline": True},
        {"name": "Status", "value": f"{icon} {norm_status}", "inline": True},
    ]
    if duration:
        fields.append({"name": "Duration", "value": duration, "inline": True})
    if clean_channel_tag:
        fields.append({"name": "Channel", "value": f"`#{clean_channel_tag}`", "inline": True})
    if clean_commit_url:
        fields.append(
            {
                "name": "Commit",
                "value": f"[{_commit_link_label(clean_commit_url)}]({clean_commit_url})",
                "inline": True,
            }
        )

    embed: dict = {
        "title": f"{icon} [{agent}] {title}"[:256],
        "color": color,
        "fields": fields,
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    }
    if clean_commit_url:
        embed["url"] = clean_commit_url
    if clean_channel_tag:
        embed["footer"] = {"text": f"#{clean_channel_tag}"}
    if detail:
        embed["description"] = detail[:2000]
    return {"embeds": [embed]}


def post_json(url: str, payload: dict, headers: dict[str, str] | None = None, timeout: float = 10.0) -> dict:
    req_headers = {
        "Content-Type": "application/json",
        "User-Agent": "finance-manage-ag-notify-task/1.0",
    }
    if headers:
        req_headers.update(headers)
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=req_headers, method="POST")
    started = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            latency_ms = round((time.monotonic() - started) * 1000)
            body_text = resp.read().decode("utf-8", errors="replace").strip()
            parsed = None
            if body_text:
                try:
                    parsed = json.loads(body_text)
                except json.JSONDecodeError:
                    parsed = None
            return {
                "status": "sent",
                "http_status": resp.status,
                "latency_ms": latency_ms,
                **({"response_status": parsed.get("status")} if isinstance(parsed, dict) and "status" in parsed else {}),
            }
    except urllib.error.HTTPError as exc:
        latency_ms = round((time.monotonic() - started) * 1000)
        return {
            "status": "failed",
            "http_status": exc.code,
            "latency_ms": latency_ms,
            "error": f"HTTP {exc.code}",
        }
    except urllib.error.URLError as exc:
        latency_ms = round((time.monotonic() - started) * 1000)
        return {
            "status": "failed",
            "http_status": 0,
            "latency_ms": latency_ms,
            "error": type(exc.reason).__name__ if exc.reason else "URLError",
        }
    except TimeoutError:
        latency_ms = round((time.monotonic() - started) * 1000)
        return {
            "status": "failed",
            "http_status": 0,
            "latency_ms": latency_ms,
            "error": "TimeoutError",
        }


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Send a local-task done notification to Discord webhook and/or Bridge /api/notify/local-task."
    )
    parser.add_argument("--agent", default="local-agent", help="Agent or runner name (e.g. Hermes, OpenCode, CI)")
    parser.add_argument("--title", required=True, help="Short task title")
    parser.add_argument("--status", default="done", help="Task status (done, failed, warn, info)")
    parser.add_argument("--duration", default="", help="Elapsed time (e.g. 42s, 2m10s)")
    parser.add_argument("--detail", default="", help="Optional concise summary / commit / UUID")
    parser.add_argument("--commit-url", default="", help="Optional clickable commit/PR URL for Discord embed")
    parser.add_argument(
        "--channel-tag",
        choices=("local-tasks", "ci"),
        default="",
        help="Optional channel tag badge (local-tasks or ci)",
    )
    parser.add_argument(
        "--target",
        choices=("auto", "discord", "bridge", "both"),
        default="auto",
        help="Delivery target (default: auto)",
    )
    parser.add_argument("--env-file", default=str(ROOT / ".env.local"), help="Path to .env.local")
    parser.add_argument("--timeout", type=float, default=10.0, help="HTTP timeout in seconds")
    parser.add_argument("--dry-run", action="store_true", help="Print sanitized payload without sending")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    file_env = load_env_file(pathlib.Path(args.env_file))

    channel_tag = (args.channel_tag or "").strip().lower()
    if channel_tag == "ci":
        discord_webhook_url = (
            resolve_env(file_env, "DISCORD_CI_WEBHOOK_URL")
            or resolve_env(file_env, "DISCORD_TASKS_WEBHOOK_URL")
        )
    else:
        discord_webhook_url = resolve_env(file_env, "DISCORD_TASKS_WEBHOOK_URL")
    bridge_url = (
        resolve_env(file_env, "BRIDGE_URL")
        or resolve_env(file_env, "BRIDGE_BASE_URL")
        or DEFAULT_BRIDGE_URL
    ).rstrip("/")
    bridge_token = resolve_env(file_env, "BRIDGE_API_TOKEN")

    agent = args.agent.strip()[:60] or "local-agent"
    title = args.title.strip()[:200]
    status = args.status.strip().lower() or "done"
    duration = args.duration.strip()[:40]
    detail = args.detail.strip()[:1000]
    commit_url = _sanitize_commit_url(args.commit_url)

    discord_payload = build_discord_payload(
        agent,
        title,
        status,
        duration,
        detail,
        commit_url=commit_url,
        channel_tag=channel_tag,
    )
    bridge_payload = {
        "agent": agent,
        "title": title,
        "status": status,
        "duration": duration,
        "detail": detail,
        **({"commit_url": commit_url} if commit_url else {}),
        **({"channel_tag": channel_tag} if channel_tag else {}),
    }

    want_discord = args.target in ("auto", "discord", "both")
    want_bridge = args.target in ("auto", "bridge", "both")

    if args.dry_run:
        out = {
            "ok": True,
            "dry_run": True,
            "target": args.target,
            "configured": {
                "discord_webhook": bool(discord_webhook_url),
                "bridge_token": bool(bridge_token),
            },
            "discord_payload": discord_payload,
            "bridge_payload": bridge_payload,
        }
        print(json.dumps(out, ensure_ascii=False))
        return 0

    result: dict = {"ok": False, "agent": agent, "title": title, "status": status}

    discord_sent = False
    if want_discord:
        if discord_webhook_url:
            res = post_json(discord_webhook_url, discord_payload, timeout=args.timeout)
            result["discord"] = res
            discord_sent = res["status"] == "sent"
        else:
            result["discord"] = {"status": "skipped", "reason": "DISCORD_TASKS_WEBHOOK_URL not configured"}

    bridge_sent = False
    if want_bridge:
        if bridge_token:
            payload = dict(bridge_payload)
            if discord_sent and args.target in ("auto", "both"):
                payload["channels"] = ["telegram"]
            res = post_json(
                f"{bridge_url}/api/notify/local-task",
                payload,
                headers={"X-Bridge-Token": bridge_token},
                timeout=args.timeout,
            )
            result["bridge"] = res
            bridge_sent = res["status"] == "sent"
        else:
            result["bridge"] = {"status": "skipped", "reason": "BRIDGE_API_TOKEN not configured"}

    result["ok"] = discord_sent or bridge_sent
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())

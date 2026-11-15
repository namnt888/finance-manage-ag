#!/usr/bin/env python3
"""
RCGV.vn Auto-Discovery & Credit Card Rule Extractor (`rcgv_card_rules.py`)
==========================================================================
Allows AI Agents in `finance-manage-ag` to automatically search and extract
detailed Vietnamese credit card cashback rules, MCC codes, tiers, min-spend,
and caps from `https://rcgv.vn/` WITHOUT requiring the user to provide a link.

Usage:
  1. Search RCGV by card name:
     python3 scripts/rcgv_card_rules.py search "VPBank Lady"
  2. Fetch & extract structured rules (accepts either a card name OR an rcgv.vn URL):
     python3 scripts/rcgv_card_rules.py fetch "Shinhan Supreme"
     python3 scripts/rcgv_card_rules.py fetch "https://rcgv.vn/vpbank-lady-mastercard/"
"""

import argparse
import json
import sys
import urllib.parse
import urllib.request
from html.parser import HTMLParser


USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15"


class RCGVArticleParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.skip_depth = 0
        self.current_tag = None
        self.lines = []
        self.buf = []
        self.in_table_row = False
        self.row_cells = []

    def _flush_buf(self):
        text = " ".join("".join(self.buf).split())
        self.buf = []
        return text

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "nav", "footer", "header", "svg", "noscript"):
            self.skip_depth += 1
            return
        if self.skip_depth > 0:
            return
        if tag in ("h1", "h2", "h3", "h4", "p", "li"):
            prev = self._flush_buf()
            if prev:
                self.lines.append(prev)
            self.current_tag = tag
        elif tag == "tr":
            prev = self._flush_buf()
            if prev:
                self.lines.append(prev)
            self.in_table_row = True
            self.row_cells = []
        elif tag in ("td", "th") and self.in_table_row:
            self.buf = []

    def handle_endtag(self, tag):
        if tag in ("script", "style", "nav", "footer", "header", "svg", "noscript"):
            if self.skip_depth > 0:
                self.skip_depth -= 1
            return
        if self.skip_depth > 0:
            return
        if tag in ("td", "th") and self.in_table_row:
            cell_txt = self._flush_buf()
            self.row_cells.append(cell_txt)
        elif tag == "tr" and self.in_table_row:
            if any(self.row_cells):
                self.lines.append("| " + " | ".join(self.row_cells) + " |")
            self.in_table_row = False
            self.row_cells = []
        elif tag in ("h1", "h2", "h3", "h4", "p", "li"):
            txt = self._flush_buf()
            if txt:
                prefix = {
                    "h1": "# ",
                    "h2": "## ",
                    "h3": "### ",
                    "h4": "#### ",
                    "li": "- ",
                }.get(tag, "")
                self.lines.append(prefix + txt)
            self.current_tag = None

    def handle_data(self, data):
        if self.skip_depth == 0:
            self.buf.append(data)


def http_get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=12) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace"))


def http_get_html(url):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=12) as resp:
        return resp.read().decode("utf-8", errors="replace")


def search_rcgv(query, limit=8):
    q_enc = urllib.parse.quote(query)
    results = []
    seen = set()

    # 1. Query WP posts endpoint (structured card pages)
    try:
        posts = http_get_json(f"https://rcgv.vn/wp-json/wp/v2/posts?search={q_enc}&per_page={limit}")
        for p in posts:
            link = p.get("link")
            title = (p.get("title") or {}).get("rendered", "")
            if link and link not in seen:
                seen.add(link)
                results.append({"title": title, "url": link, "source": "card_page"})
    except Exception:
        pass

    # 2. Query WP global search endpoint (articles, reviews, MCC guides)
    try:
        items = http_get_json(f"https://rcgv.vn/wp-json/wp/v2/search?search={q_enc}&per_page={limit}")
        for it in items:
            link = it.get("url")
            title = it.get("title", "")
            if link and link not in seen:
                seen.add(link)
                results.append({"title": title, "url": link, "source": it.get("subtype", "article")})
    except Exception:
        pass

    return results


def fetch_rcgv_article(target):
    if target.startswith("http://") or target.startswith("https://"):
        url = target
        matched_results = [{"title": target, "url": url, "source": "direct_url"}]
    else:
        matched_results = search_rcgv(target, limit=5)
        if not matched_results:
            raise RuntimeError(f"No results found on rcgv.vn for query: {target}")
        url = matched_results[0]["url"]

    html = http_get_html(url)
    parser = RCGVArticleParser()
    parser.feed(html)

    # Filter out boilerplate footer/login lines
    filtered = []
    for line in parser.lines:
        if "CÔNG TY TNHH TRUYỀN THÔNG RCGV GROUP" in line or "Đăng nhập để viết đánh giá" in line:
            break
        filtered.append(line)

    return {
        "resolved_url": url,
        "related_matches": matched_results[:5],
        "extracted_markdown": "\n".join(filtered),
    }


def main():
    parser = argparse.ArgumentParser(description="RCGV.vn Credit Card Rule Auto-Discovery & Extractor")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_search = sub.add_parser("search", help="Search rcgv.vn for credit card pages & review articles")
    p_search.add_argument("query", help="Card name (e.g. 'Shinhan Supreme', 'VIB Max', 'VPBank Lady')")

    p_fetch = sub.add_parser("fetch", help="Fetch and parse full cashback rules from rcgv.vn URL or card name")
    p_fetch.add_argument("target", help="Either a card name or a full https://rcgv.vn/... URL")
    p_fetch.add_argument("--json", action="store_true", help="Output JSON instead of Markdown")

    args = parser.parse_args()
    if args.cmd == "search":
        res = search_rcgv(args.query)
        print(json.dumps(res, ensure_ascii=False, indent=2))
    elif args.cmd == "fetch":
        res = fetch_rcgv_article(args.target)
        if args.json:
            print(json.dumps(res, ensure_ascii=False, indent=2))
        else:
            print(f"<!-- Resolved URL: {res['resolved_url']} -->")
            for m in res["related_matches"]:
                print(f"<!-- Match: {m['title']} -> {m['url']} -->")
            print(res["extracted_markdown"])


if __name__ == "__main__":
    main()

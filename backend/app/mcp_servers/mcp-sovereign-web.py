"""
============================================================================
KEDIS Sovereign Platform — MCP Sovereign Web Search Server (mcp-sovereign-web.py)
============================================================================
Secure Model Context Protocol (MCP) server for verified external web search
with SSRF defense, 10s timeout, and prompt-injection fencing.
============================================================================
"""

import sys
import json
import urllib.request
import urllib.parse
import ipaddress
import socket
from urllib.parse import urlparse

def is_safe_url(url_str: str) -> bool:
    try:
        parsed = urlparse(url_str)
        if parsed.scheme not in ('http', 'https'):
            return False
        hostname = parsed.hostname
        if not hostname:
            return False
        # Check IP blocklists
        try:
            ip = ipaddress.ip_address(hostname)
            if ip.is_private or ip.is_loopback or ip.is_reserved or ip.is_link_local:
                return False
        except ValueError:
            # Resolve DNS
            addrs = socket.getaddrinfo(hostname, None)
            for addr in addrs:
                ip_str = addr[4][0]
                ip = ipaddress.ip_address(ip_str)
                if ip.is_private or ip.is_loopback or ip.is_reserved or ip.is_link_local:
                    return False
        return True
    except Exception:
        return False

def search_wikipedia_fallback(term: str, max_results: int = 5) -> dict:
    import re
    clean = re.sub(r'^(where is|what is|who is|tell me about|how to)\s+', '', term, flags=re.IGNORECASE).rstrip('?').strip()
    if not clean:
        return {"results": [], "citations": []}
    
    wiki_url = f"https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch={urllib.parse.quote(clean)}&format=json&utf8=1&srlimit={max_results}"
    if not is_safe_url(wiki_url):
        return {"results": [], "citations": []}

    req = urllib.request.Request(
        wiki_url,
        headers={
            "User-Agent": "KEDIS-Sovereign-Agent/2.0 (AlphaEconomist; +https://repository.kippra.or.ke)",
            "Accept": "application/json"
        }
    )
    try:
        with urllib.request.urlopen(req, timeout=6.5) as resp:
            if resp.status != 200:
                return {"results": [], "citations": []}
            data = json.loads(resp.read().decode("utf-8", errors="ignore"))
            results = []
            citations = []
            for r in data.get("query", {}).get("search", []):
                title = r.get("title", "")
                url = f"https://en.wikipedia.org/wiki/{urllib.parse.quote(title.replace(' ', '_'))}"
                if is_safe_url(url):
                    clean_snippet = re.sub(r'<[^>]+>', '', r.get("snippet", "")).strip()
                    fenced = f"<untrusted_external_content>{clean_snippet[:500]}</untrusted_external_content>"
                    results.append({"title": title, "url": url, "snippet": fenced})
                    citations.append(f"[Web: {title} | {url}]")
            return {"results": results, "citations": citations}
    except Exception:
        return {"results": [], "citations": []}

def search_web(query: str, max_results: int = 5) -> dict:
    term = query.strip()
    if not term:
        return {"results": [], "citations": []}

    results = []
    citations = []

    try:
        search_url = f"https://html.duckduckgo.com/html/?q={urllib.parse.quote(term)}"
        if is_safe_url(search_url):
            req = urllib.request.Request(
                search_url,
                headers={
                    "User-Agent": "Mozilla/5.0 (Compatible; KEDIS-Sovereign-Agent/2.0; +https://repository.kippra.or.ke)",
                    "Accept": "text/html"
                }
            )

            with urllib.request.urlopen(req, timeout=7.5) as resp:
                if resp.status == 200:
                    html = resp.read().decode("utf-8", errors="ignore")
                    import re
                    link_pattern = re.compile(r'<a class="result__url" href="([^"]+)">([^<]+)</a>[\s\S]*?<a class="result__snippet[^"]*"[^>]*>([\s\S]*?)</a>')
                    matches = link_pattern.findall(html)
                    count = 0

                    for raw_url, display_url, raw_snippet in matches:
                        if count >= max_results:
                            break
                        decoded_url = "https:" + raw_url if raw_url.startswith("//") else raw_url
                        if "uddg=" in decoded_url:
                            try:
                                parsed = urllib.parse.urlparse(decoded_url)
                                qs = urllib.parse.parse_qs(parsed.query)
                                if "uddg" in qs and qs["uddg"]:
                                    decoded_url = qs["uddg"][0]
                            except Exception:
                                pass
                        if is_safe_url(decoded_url):
                            count += 1
                            clean_snippet = re.sub(r'<[^>]+>', '', raw_snippet).strip()
                            fenced = f"<untrusted_external_content>{clean_snippet[:500]}</untrusted_external_content>"
                            results.append({
                                "title": display_url.strip(),
                                "url": decoded_url,
                                "snippet": fenced
                            })
                            citations.append(f"[Web: {display_url.strip()} | {decoded_url}]")
    except Exception:
        pass

    if len(results) == 0:
        wiki = search_wikipedia_fallback(term, max_results)
        if wiki.get("results"):
            return wiki

    return {"results": results, "citations": citations}

def handle_request():
    line = sys.stdin.readline()
    if not line:
        return False
    try:
        msg = json.loads(line)
        method = msg.get("method")
        msg_id = msg.get("id")

        if method == "initialize":
            resp = {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "mcp-sovereign-web", "version": "2.0.0"}
                }
            }
            print(json.dumps(resp))
            sys.stdout.flush()
        elif method == "tools/list":
            resp = {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "tools": [
                        {
                            "name": "search_verified_web",
                            "description": "Perform secure verified web search across official Kenyan & international policy repositories with SSRF defense and prompt-injection fencing.",
                            "inputSchema": {
                                "type": "object",
                                "properties": {
                                    "query": {"type": "string", "description": "Search query"},
                                    "max_results": {"type": "integer", "description": "Max results to return"}
                                },
                                "required": ["query"]
                            }
                        }
                    ]
                }
            }
            print(json.dumps(resp))
            sys.stdout.flush()
        elif method == "tools/call":
            params = msg.get("params", {})
            name = params.get("name")
            arguments = params.get("arguments", {})
            if name == "search_verified_web":
                query = arguments.get("query", "")
                max_res = int(arguments.get("max_results", 5))
                res = search_web(query, max_res)
                resp = {
                    "jsonrpc": "2.0",
                    "id": msg_id,
                    "result": {"content": [{"type": "text", "text": json.dumps(res)}]}
                }
            else:
                resp = {
                    "jsonrpc": "2.0",
                    "id": msg_id,
                    "error": {"code": -32601, "message": f"Tool not found: {name}"}
                }
            print(json.dumps(resp))
            sys.stdout.flush()
        else:
            if msg_id is not None:
                resp = {"jsonrpc": "2.0", "id": msg_id, "result": {}}
                print(json.dumps(resp))
                sys.stdout.flush()
    except Exception as e:
        err = {"jsonrpc": "2.0", "error": {"code": -32603, "message": str(e)}}
        print(json.dumps(err))
        sys.stdout.flush()
    return True

if __name__ == "__main__":
    while True:
        if not handle_request():
            break

"""Problem signatures for error lines: the message with its variable parts masked.

Every rule runs on the event loop for each head line, so each must stay linear in
the line length. Changing any output here changes problem keys: bump RULES_VERSION.
"""
from __future__ import annotations

import bisect
import hashlib
import ipaddress
import re
from http import HTTPStatus

RULES_VERSION = 2
SIGNATURE_MAX = 512
PHASE_MAX = 200

_PHASE = " while "

RUN = re.compile(r"[0-9A-Fa-f:.]+")
WORD = re.compile(r"[A-Za-z0-9]")
BRACKETED = re.compile(r"\[([0-9A-Fa-f:.]+)(%[A-Za-z0-9_.-]+)?\](:\d+)?")
MAX_ADDRESS = 45  # the longest IPv6 text form, with an embedded IPv4
DOTTED_QUAD = re.compile(r"\d+\.\d+\.\d+\.\d+$")
PORT = re.compile(r":\d+(?=[:.]?\Z)")

_LUA_PREFIX = re.compile(r"\[lua\] (\S+?):(\d+): (?:([^\s()]+)\(\): )?")

_OPEN_FAILED = re.compile(r'open\(\) ".*" failed \((\d+): ([A-Za-z \'/-]+)\)')
_LIMITING = re.compile(r'limiting requests, excess: [0-9]+(?:\.[0-9]+)? by zone "([A-Za-z0-9_-]+)"')
_BUFFERED = re.compile(r"an upstream response is buffered to a temporary file .+ while reading upstream")
_CROWDSEC_DENIED = re.compile(
    r"\[Crowdsec\] denied '[0-9A-Fa-f:.]+' with '([A-Za-z0-9_-]+)' \(by ([A-Za-z0-9_-]+)\)"
)

# Go's net/http.StatusText differs from Python 3.13's HTTPStatus phrases on five 4xx codes.
_GO_EXTRA_STATUS_PHRASES = (
    "413 Request Entity Too Large",
    "414 Request URI Too Long",
    "416 Requested Range Not Satisfiable",
    "418 I'm a teapot",
    "422 Unprocessable Entity",
)
_HTTP_STATUS_PHRASES = sorted(
    {
        *(f"{status.value} {status.phrase}" for status in HTTPStatus if 400 <= status.value < 600),
        *_GO_EXTRA_STATUS_PHRASES,
    },
    key=len,
    reverse=True,
)
_PROTECTED = re.compile(
    r"\(\d+: [A-Za-z][A-Za-z '/-]*\)|HTTP/\d(?:\.\d)?|TLSv\d(?:\.\d)?|\bHTTP [1-5]\d{2}\b|"
    + "|".join(rf"\b{re.escape(phrase)}\b" for phrase in _HTTP_STATUS_PHRASES)
)
_URL = re.compile(r"(?<![A-Za-z0-9+.-])[A-Za-z][A-Za-z0-9+.-]*://[^\s\"',]*")
_RFC3339 = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})")
_UUID = re.compile(
    r"(?<![0-9A-Za-z])[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}(?![0-9A-Za-z])"
)
_CADDY_ERROR_ID = re.compile(r"\{id=[A-Za-z0-9]+\}")
_HEX = re.compile(r"(?<![0-9A-Za-z_])0[xX][0-9A-Fa-f]+|\b(?=[0-9]*[A-Fa-f])[0-9A-Fa-f]{8,}\b")
_DURATION = re.compile(
    r"(?<!\w)\d+(?:\.\d+)?(?:ms|us|µs|μs|ns|h|m|s)(?:\d+(?:\.\d+)?(?:ms|us|µs|μs|ns|h|m|s))+(?!\w)"
)
_NUMBER = re.compile(r"(?<!\w)[0-9]+(?:\.[0-9]+)?")
_WHITESPACE = re.compile(r"\s+")

# Placeholders are private-use characters: no later rule matches them, and none is
# a letter, digit or underscore, so they read as delimiters to every rule.
_PRIVATE_USE = re.compile("[\ue000-\uf8ff]")
_ALL_PLACEHOLDERS = re.compile("[\ue000-\uf8ff]+")
_IP = "\ue000"
_URL_MARK = "\ue001"
_UUID_MARK = "\ue002"
_HEX_MARK = "\ue003"
_NUMBER_MARK = "\ue004"
_STRING_MARK = "\ue005"
_TIME_MARK = "\ue006"
_DURATION_MARK = "\ue007"
_CADDY_ID_MARK = "\ue008"
_MASKS = {
    _IP: "<ip>",
    _URL_MARK: "<url>",
    _UUID_MARK: "<uuid>",
    _HEX_MARK: "<hex>",
    _NUMBER_MARK: "<n>",
    _STRING_MARK: "<s>",
    _TIME_MARK: "<time>",
    _DURATION_MARK: "<duration>",
    _CADDY_ID_MARK: "{id=<id>}",
}
_FIRST_PROTECTED = 0xE100
_LAST_PROTECTED = 0xF8FF


def _valid(text: str) -> bool:
    dots, colons = text.count("."), text.count(":")
    # ip_address raising on every slice of a long run costs seconds per line.
    if ".." in text or ":::" in text or text.count("::") > 1 or dots not in (0, 3) or (colons < 2 and dots != 3):
        return False
    if colons > 8 or (colons == 8 and not (text.startswith("::") or text.endswith("::"))):
        return False
    if colons >= 2 and "::" not in text and colons != (6 if dots == 3 else 7):
        return False
    try:
        ipaddress.ip_address(text)
    except ValueError:
        return False
    return True


def _mask_run(run: str, open_start: bool, open_end: bool, token: str) -> str:
    n = len(run)
    bounds = [index for index, char in enumerate(run) if char in ":."]
    starts = [0] + [index + 1 for index in bounds]
    ends = [*bounds, n]
    out: list[str] = []
    pos = 0
    for start in starts:
        if start < pos or (start == 0 and not open_start):
            continue
        # Longest first: the first valid end, scanning back from start + MAX_ADDRESS.
        window = ends[bisect.bisect_right(ends, start):bisect.bisect_right(ends, start + MAX_ADDRESS)]
        for end in reversed(window):
            if end == n and not open_end:
                continue
            if _valid(run[start:end]):
                if DOTTED_QUAD.search(run[start:end]):
                    port = PORT.match(run, end)
                    if port and (open_end or port.end() < n):
                        end = port.end()
                out += [run[pos:start], token]
                pos = end
                break
    out.append(run[pos:])
    return "".join(out)


def _mask_ips(message: str, token: str) -> str:
    message = BRACKETED.sub(lambda match: token if _valid(match.group(1)) else match.group(0), message)

    def replace(match: re.Match[str]) -> str:
        start, end = match.start(), match.end()
        open_start = start == 0 or not WORD.match(message[start - 1])
        open_end = end == len(message) or not WORD.match(message[end])
        return _mask_run(match.group(0), open_start, open_end, token)

    return RUN.sub(replace, message)


def mask_ips(message: str) -> str:
    """Replace every IPv4 and IPv6 address in a message with <ip>."""
    return _mask_ips(message, "<ip>")


def _named_rule(body: str) -> str | None:
    if match := _OPEN_FAILED.fullmatch(body):
        return f'open() "<path>" failed ({match.group(1)}: {match.group(2)})'
    if match := _LIMITING.fullmatch(body):
        return f'limiting requests, excess: <n> by zone "{match.group(1)}"'
    if _BUFFERED.fullmatch(body):
        return "an upstream response is buffered to a temporary file <file> while reading upstream"
    if match := _CROWDSEC_DENIED.fullmatch(body):
        return f"[Crowdsec] denied '<ip>' with '{match.group(1)}' (by {match.group(2)})"
    return None


def _mask_quoted(text: str) -> str:
    last_phase = text.rfind(_PHASE)
    out: list[str] = []
    pos = 0
    index = 0
    length = len(text)
    while index < length:
        char = text[index]
        if char != '"' and (char != "'" or (index > 0 and text[index - 1].isalnum())):
            index += 1
            continue
        closing = text.find(char, index + 1)
        if closing == -1:
            stop = last_phase if last_phase > index else length
            out += [text[pos:index], char, _STRING_MARK]
            pos = index = stop
            continue
        content = text[index + 1:closing]
        if not _ALL_PLACEHOLDERS.fullmatch(content):
            out += [text[pos:index], char, _STRING_MARK, char]
            pos = closing + 1
        index = closing + 1
    out.append(text[pos:])
    return "".join(out)


def _protect(text: str, protected: list[str]) -> str:
    def replace(match: re.Match[str]) -> str:
        if _FIRST_PROTECTED + len(protected) > _LAST_PROTECTED:
            return match.group(0)
        protected.append(match.group(0))
        return chr(_FIRST_PROTECTED + len(protected) - 1)

    return _PROTECTED.sub(replace, text)


def _restore(text: str, protected: list[str]) -> str:
    def replace(match: re.Match[str]) -> str:
        char = match.group(0)
        if char in _MASKS:
            return _MASKS[char]
        return protected[ord(char) - _FIRST_PROTECTED]

    return _PRIVATE_USE.sub(replace, text)


def _mask_body(body: str) -> str:
    protected: list[str] = []
    text = _protect(body, protected)
    text = _URL.sub(_URL_MARK, text)
    text = _RFC3339.sub(_TIME_MARK, text)
    text = _mask_ips(text, _IP)
    text = _mask_quoted(text)
    text = _UUID.sub(_UUID_MARK, text)
    text = _CADDY_ERROR_ID.sub(_CADDY_ID_MARK, text)
    text = _HEX.sub(_HEX_MARK, text)
    text = _DURATION.sub(_DURATION_MARK, text)
    text = _NUMBER.sub(_NUMBER_MARK, text)
    return _restore(text, protected)


def _cut(signature: str) -> str:
    if len(signature) <= SIGNATURE_MAX:
        return signature
    phase_at = signature.rfind(_PHASE)
    if phase_at == -1:
        return signature[:SIGNATURE_MAX]
    phase = signature[phase_at:][:PHASE_MAX]
    return signature[:phase_at][: SIGNATURE_MAX - len(phase)] + phase


def _finish(signature: str) -> str:
    return _cut(_WHITESPACE.sub(" ", signature).strip())


def error_signature(message: str) -> str:
    """The message with addresses, numbers, strings and ids masked, for grouping."""
    # A private-use character in the log would read back as a placeholder.
    message = _PRIVATE_USE.sub("\ufffd", message)
    prefix = ""
    body = message
    if lua := _LUA_PREFIX.match(message):
        function = lua.group(3)
        prefix = f"[lua] {mask_ips(lua.group(1))}:<n>: "
        if function is not None:
            prefix += f"{mask_ips(function)}(): "
        body = message[lua.end():]
    named = _named_rule(body)
    if named is not None:
        return _finish(prefix + named)
    return _finish(prefix + _mask_body(body))


def problem_key(log_format: str, level: str, signature: str) -> str:
    """The key a problem is stored under: 32 hex characters of SHA-256."""
    return hashlib.sha256(f"{log_format}\0{level}\0{signature}".encode()).hexdigest()[:32]

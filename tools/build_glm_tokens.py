"""Build the GLM-4.6 decode table for the site: line N = token N in its byte-level form (no newlines inside)."""
import json, sys, hashlib
src, dst = sys.argv[1], sys.argv[2]
raw = open(src, "rb").read()
t = json.loads(raw)
vocab = t["model"]["vocab"]
added = {a["id"]: a["content"] for a in t["added_tokens"]}
size = max(max(vocab.values()), max(added)) + 1
table = [None] * size
for tok, i in vocab.items():
    table[i] = tok
for i, tok in added.items():
    assert table[i] is None or table[i] == tok, (i, tok)
    table[i] = tok
missing = [i for i, x in enumerate(table) if x is None]
assert not missing, missing[:10]
assert not any("\n" in x or "\r" in x for x in table), "a token holds a line break"
# every character must be one of the 256 byte-level characters, so the site can turn it back into bytes
bs = list(range(33, 127)) + list(range(161, 173)) + list(range(174, 256))
cs = bs[:]
n = 0
for b in range(256):
    if b not in bs:
        bs.append(b); cs.append(256 + n); n += 1
chars = {chr(c) for c in cs}
bad = [(i, x) for i, x in enumerate(table) if any(ch not in chars for ch in x)]
assert not bad, bad[:5]
body = "\n".join(table)
open(dst, "w", encoding="utf-8").write(body)
print("tokens", size, "| bytes", len(body.encode()), "| source sha256", hashlib.sha256(raw).hexdigest())

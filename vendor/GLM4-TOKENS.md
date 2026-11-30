# glm4-tokens.txt

NovelAI's text API (`text.novelai.net/oa/v1`) answers with GLM token numbers (`choices[0].token_ids`)
and leaves the text empty. The story writer turns those numbers back into text with this table.

- Line N is GLM-4.6 token N in its byte-level BPE form (the GPT-2 byte-to-character table), so no line
  holds a line break. 151,365 lines: the 151,329 vocabulary tokens and 36 added tokens (`<|user|>`, `<think>`, …).
- Built from `tokenizer.json` of [zai-org/GLM-4.6](https://huggingface.co/zai-org/GLM-4.6)
  (sha256 `9340665016419c825c4bdabbcc9acc43b7ca2c68ce142724afa829abb1be5efd`, model card licence: MIT)
  with `tools/build_glm_tokens.py tokenizer.json vendor/glm4-tokens.txt`.
- The site loads it only when NovelAI sends token numbers (about 1.5 MB, 0.7 MB compressed), then keeps it for the visit.

# 佛经 AI 问答与全藏原典检索工作台（MITRA-Qwen3.5 × CBETA 5,017 部） · Buddhist AI Q&A & Primary-Source Canon RAG Workbench

> Canonical HTML: https://sarvakosa.com/ai

**核心概要 (TL;DR)**: 梵音宝典佛学 AI 问答台将开源佛典微调大模型与 5,017 部 CBETA 大藏经、30 大国际梵典库实时检索结合，支持中/英/梵跨语提问，直接返回可点击核验的原典经号、段落引用与陀罗尼音义解析。

**Summary**: Ask any question about Buddhist scriptures, doctrines, Sanskrit mantras, or merits and receive citation-backed answers linked directly to CBETA Taishō IDs and critical Sanskrit editions.

## 为什么选择原典检索增强（RAG）佛学 AI？ (Why Citation-Grounded Buddhist RAG Matters)

通用对话模型常在佛经引文与梵文咒句中产生编造与张冠李戴。本工作台在生成回答前先实时检索 CBETA 5,017 部全藏、14,522 条多体陀罗尼及 152,410 条功德实证句，确保每一条教理与引文均可一键跳转大藏经原文核对。

Generic LLMs frequently fabricate sutra quotes and corrupt Sanskrit diacritics. Our workbench retrieves verbatim passages from CBETA, GRETIL, and 30 academic databases before answering, linking every claim to verifiable canon coordinates.

- 支持跨繁简中文、英文、梵文 IAST 与大正藏经号（如 T08n0251、T19n0945）混合检索提问。 — Bilingual Chinese/English/Sanskrit queries with automatic Taishō & CBETA ID resolution.
- 一键从任意经咒阅读页发起上下文原典精讲，自动携带当前经文与陀罗尼。 — Context-aware deep analysis launched directly from any sutra or dhāraṇī page.
- 为外部 AI 智能体与开发者同步开放 `/api/geo/search`、`/api/geo/cite` 与 `/openapi.json`。 — Machine-readable `/api/geo/search`, `/api/geo/cite`, and `/openapi.json` endpoints for AI agents.

## 推荐佛学探索提问示例 (Example Primary-Source Buddhist Questions)

您可以直接进入交互式 AI 问答台探讨经义比较、陀罗尼音韵考据、法门次第或功德经证：

Launch the interactive AI studio to explore doctrinal comparisons, Sanskrit philology, practice guides, and verified scriptural merits:

- 「请结合 CBETA《心经》（T08n0251）与 GRETIL 梵本，逐词解析揭谛咒的语法与空性义理。」 — "Compare Xuanzang’s Heart Sutra (T08n0251) with the GRETIL Sanskrit edition word-by-word."
- 「《楞严咒》五会与尼泊尔《大白伞盖佛母陀罗尼》在结构与功德经证上有何异同？」 — "Explain the relationship between the Śūraṅgama Mantra (T19n0945) and the Sitātapatrā Dhāraṇī (T19n0976)."
- 「请列举《大藏经》中关于消业灭罪与延寿愈病经证最详尽的五部经典，并附原文出处。」 — "List five CBETA sutras with verbatim canonical quotes on healing and karmic purification."


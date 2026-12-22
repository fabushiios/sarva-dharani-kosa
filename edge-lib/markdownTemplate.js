/**
 * edge-lib/markdownTemplate.js
 *
 * Citation-ready, RAG-optimized Markdown renderers for `.md` twin routes
 * and `Accept: text/markdown` content negotiation across https://sarvakosa.com.
 */

import {
  CANONICAL_ORIGIN,
  MERIT_OBJECT_LABELS,
  MERIT_TAG_TO_SLUG,
  SITE_NAME_FULL,
  TOPIC_GROUP_META,
  encodePathSegment,
} from './seoAssets.js';
import {
  cleanDharaniDisplayTitle,
  enrichSeoVerse,
} from './sanskritRuntime.js';

function mdCell(val) {
  return String(val ?? '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function mdHeaderBlock({ title, canonicalUrl, spaUrl, metadata = [] }) {
  const lines = [`# ${title}`, ''];
  lines.push(`- **Canonical URL**: ${canonicalUrl}`);
  if (spaUrl) {
    lines.push(`- **Interactive Reader (48kHz Audio / 28-Lang / AI)**: ${spaUrl}`);
  }
  lines.push(`- **Source Platform**: ${SITE_NAME_FULL} (${CANONICAL_ORIGIN})`);
  for (const [k, v] of metadata) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      lines.push(`- **${k}**: ${String(v).trim()}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

function mdMeritsBlock(meritProfile, maxQuotes = 10) {
  if (!meritProfile || !meritProfile.hasMerits) return '';
  const lines = ['## 原典验证功德与经证 · Verified CBETA Merit Quotes (MERIT-SPEC v4.0)', ''];
  const summary = meritProfile.summaryZh || meritProfile.shortSummaryZh;
  if (summary) lines.push(`**功德综述**: ${summary}`, '');
  if (meritProfile.practiceConditionZh) {
    lines.push(`**受持条件**: ${meritProfile.practiceConditionZh}`, '');
  }
  if (Array.isArray(meritProfile.tags) && meritProfile.tags.length > 0) {
    const tagLinks = meritProfile.tags.map((t) => {
      const slug = MERIT_TAG_TO_SLUG[t];
      return slug ? `[${t}](${CANONICAL_ORIGIN}/merits/${slug}.md)` : t;
    });
    lines.push(`**功德标签**: ${tagLinks.join(' · ')}`, '');
  }
  if (Array.isArray(meritProfile.bulletPointsZh) && meritProfile.bulletPointsZh.length > 0) {
    for (const b of meritProfile.bulletPointsZh.slice(0, 8)) {
      lines.push(`- ${b}`);
    }
    lines.push('');
  }
  if (Array.isArray(meritProfile.evidenceQuotes) && meritProfile.evidenceQuotes.length > 0) {
    lines.push('### CBETA 原典逐字核验经证摘录', '');
    for (const q of meritProfile.evidenceQuotes.slice(0, maxQuotes)) {
      const objLbl = q.targetObject ? MERIT_OBJECT_LABELS[q.targetObject] || q.targetObject : '';
      lines.push(`> 「${q.quote}」`);
      const refParts = [
        q.sourceRef ? `出处: ${q.sourceRef}` : '',
        objLbl ? `对象: ${objLbl}` : '',
        q.targetNameZh ? `专称: ${q.targetNameZh}` : '',
        q.verified !== false ? 'MERIT-SPEC v4.0 Verified' : '',
      ].filter(Boolean);
      if (refParts.length) lines.push(`> — ${refParts.join(' | ')}`);
      lines.push('');
    }
  }
  return lines.join('\n');
}

function mdFaqBlock(faqs) {
  if (!Array.isArray(faqs) || faqs.length === 0) return '';
  const lines = ['## 常见问题与原典解答 · FAQ', ''];
  for (const f of faqs) {
    if (!f || (!f.qZh && !f.qEn)) continue;
    lines.push(`### ${[f.qZh, f.qEn].filter(Boolean).join(' / ')}`, '');
    if (f.aZh) lines.push(f.aZh, '');
    if (f.aEn) lines.push(f.aEn, '');
    if (f.citationRef) lines.push(`*原典出处 / Citation*: ${f.citationRef}`, '');
  }
  return lines.join('\n');
}

function mdCitationFooter(title, canonicalUrl) {
  return [
    '---',
    '## 引用格式 · How to Cite',
    `- **Markdown**: \`[${title}](${canonicalUrl})\` — ${SITE_NAME_FULL}`,
    `- **Discovery**: [LLMs Directory](${CANONICAL_ORIGIN}/llms.txt) · [Full Compendium](${CANONICAL_ORIGIN}/llms-full.txt) · [GEO API](${CANONICAL_ORIGIN}/api/geo/stats)`,
    '',
  ].join('\n');
}

export function renderDharaniDetailMarkdown({
  entry,
  aliasRecord,
  canonicalUrl,
  tldrZh,
  tldrEn,
  meritProfile,
  relatedEntries = [],
}) {
  const displayTitle =
    aliasRecord?.shortTitleZh ||
    aliasRecord?.titleZh ||
    cleanDharaniDisplayTitle(entry.titleSimp || entry.titleZh) ||
    entry.id;
  const title = [displayTitle, aliasRecord?.titleSkt || entry.titleSkt, aliasRecord?.titleEn || entry.titleEn]
    .filter(Boolean)
    .join(' · ');
  const spaUrl = `${CANONICAL_ORIGIN}/?dharani=${encodeURIComponent(entry.id)}`;
  const lines = [
    mdHeaderBlock({
      title,
      canonicalUrl,
      spaUrl,
      metadata: [
        ['Entry ID', entry.id],
        ['Database', entry.dbLabel ? `${entry.dbLabel} (${entry.dbId})` : entry.dbId],
        ['Taishō / Canon No.', aliasRecord?.taishoNo || entry.taishoNo],
        ['CBETA ID', entry.cbetaId ? `[${entry.cbetaId}](${CANONICAL_ORIGIN}/sutra/${encodePathSegment(entry.cbetaId)}.md)` : ''],
        ['Translator / 译者', entry.translator],
        ['Sūtra Source / 出处', entry.sutraSource],
        ['Deity / 本尊', entry.deity],
        ['Seed Syllable / 种子字', aliasRecord?.bija || entry.bija],
        ['Verses / 咒句数', entry.verseCount],
        ['48kHz Sanskrit Neural Audio', entry.chantable === 1 ? `Available (${canonicalUrl}#audio-player)` : 'Text / Catalog record'],
        ['Edition Citation', entry.editionCitation],
        ['External Primary Source', entry.sourceUrl],
      ],
    }),
    '## TL;DR / 核心摘要',
    '',
    tldrZh || '',
    '',
    tldrEn || '',
    '',
  ];

  if (aliasRecord?.popularZh || aliasRecord?.popularSktIast) {
    lines.push('## 通行汉译全文与梵文速览 · Standard Liturgy & Full Text', '');
    if (aliasRecord.popularSource) {
      lines.push(`> 出处：${aliasRecord.popularSource}`, '');
    }
    if (aliasRecord.popularZh) {
      lines.push(aliasRecord.popularZh, '');
    }
    if (aliasRecord.popularSktIast) {
      lines.push(`**Sanskrit IAST**: ${aliasRecord.popularSktIast}`, '');
    }
  }

  if (Array.isArray(entry.verses) && entry.verses.length > 0) {
    lines.push('## 多体梵文咒句音义对照表 · Multi-Script Verse Collation', '');
    if (entry.verseCount > entry.verses.length) {
      lines.push(`*Showing first ${entry.verses.length} of ${entry.verseCount} verses. Open interactive reader for complete recitation.*`, '');
    }
    lines.push('| # | 悉昙 Siddhaṃ | 天城文 Devanāgarī | IAST | IPA | 现代汉语拼读 | 古汉语音译 | 汉英释义 |');
    lines.push('|---:|---|---|---|---|---|---|---|');
    for (let idx = 0; idx < entry.verses.length; idx++) {
      const v = enrichSeoVerse(entry.verses[idx]);
      const mean = [v.meanZh, v.meanEn].filter(Boolean).join(' / ');
      lines.push(
        `| ${v.i ?? idx + 1} | ${mdCell(v.siddham)} | ${mdCell(v.deva)} | ${mdCell(v.iast)} | ${mdCell(v.ipa)} | ${mdCell(v.modernZh)} | ${mdCell(v.classicalZh)} | ${mdCell(mean)} |`
      );
    }
    lines.push('');
  }

  if (aliasRecord?.editionNotesZh || aliasRecord?.editionNotesEn) {
    lines.push('## 版本源流与对勘说明 · Textual Recensions & Lineage', '');
    if (aliasRecord.editionNotesZh) lines.push(aliasRecord.editionNotesZh, '');
    if (aliasRecord.editionNotesEn) lines.push(aliasRecord.editionNotesEn, '');
  }

  if (entry.summaryZh) {
    lines.push('## 经咒概述与源流 · Summary & Provenance', '', entry.summaryZh, '');
  }
  if (entry.tipsZh) {
    lines.push('## 读音与念诵提示 · Recitation Notes', '', entry.tipsZh, '');
  }
  if (Array.isArray(aliasRecord?.howToSteps) && aliasRecord.howToSteps.length > 0) {
    lines.push('## 修持念诵步骤 · How to Recite', '');
    aliasRecord.howToSteps.forEach((s, i) => {
      lines.push(`${i + 1}. **${[s.nameZh, s.nameEn].filter(Boolean).join(' / ')}**: ${s.textZh || ''} ${s.textEn || ''}`.trim());
    });
    lines.push('');
  }

  const meritsMd = mdMeritsBlock(meritProfile);
  if (meritsMd) lines.push(meritsMd);

  if (relatedEntries.length > 0) {
    lines.push('## 相关陀罗尼与经典 · Related Dhāraṇīs', '');
    for (const rel of relatedEntries) {
      const href = `${CANONICAL_ORIGIN}/dharani/${encodePathSegment(rel.slug || rel.id)}.md`;
      lines.push(`- [${rel.titleSimp || rel.titleZh}${rel.titleSkt ? ` · ${rel.titleSkt}` : ''}](${href})`);
    }
    lines.push('');
  }

  const faqMd = mdFaqBlock(aliasRecord?.faq);
  if (faqMd) lines.push(faqMd);

  lines.push(mdCitationFooter(title, canonicalUrl));
  return lines.join('\n');
}

export function renderDharaniHubMarkdown({ canonicalUrl, featured = [], stats = {} }) {
  const title = '梵文陀罗尼与真言全集目录 · Sarva-Dhāraṇī-Kośa Mantra Index';
  const lines = [
    mdHeaderBlock({
      title,
      canonicalUrl,
      spaUrl: `${CANONICAL_ORIGIN}/?tab=canon-reader`,
      metadata: [
        ['Total Entries', stats.totalDharanis || 14522],
        ['Chantable 48kHz Sanskrit Entries', stats.chantableDharanis || 8537],
        ['Total Verses', stats.totalVerses || 123388],
        ['Databases Integrated', stats.totalDatabases || 30],
      ],
    }),
    '## TL;DR / 核心摘要',
    '',
    '梵音宝典收录横跨全球 30 大国际佛典数据库的 14,522 条梵文陀罗尼与真言文献（含 123,388 句多体对照咒文与 8,537 部 48kHz 古典梵语神经语音跟诵）。',
    '',
    'Authoritative directory of 14,522 Buddhist dhāraṇīs and mantras across 30 international manuscript databases with Siddhaṃ, Devanāgarī, IAST, IPA, Chinese phonetics, and 48kHz Classical Sanskrit Neural VITS chanting.',
    '',
    '## 核心精选陀罗尼与常用真言 · Flagship Dhāraṇīs & Mantras',
    '',
    '| 中文名 | 梵文 IAST | English | 大正藏/经号 | 种子字 | Markdown 链接 |',
    '|---|---|---|---|---|---|',
  ];

  for (const f of featured) {
    const mdUrl = `${CANONICAL_ORIGIN}/dharani/${encodePathSegment(f.slug)}.md`;
    lines.push(
      `| ${mdCell(f.titleZh)} | ${mdCell(f.titleSkt)} | ${mdCell(f.titleEn)} | ${mdCell(f.taishoNo || f.cbetaId)} | ${mdCell(f.bija)} | [${mdCell(f.slug)}](${mdUrl}) |`
    );
  }
  lines.push('', mdCitationFooter(title, canonicalUrl));
  return lines.join('\n');
}

export function renderSutraDetailMarkdown({
  sutra,
  canonicalUrl,
  tldrZh,
  tldrEn,
  meritProfile,
  cbetaText,
  buleiMeta,
  relatedSutras = [],
}) {
  const titleZh = sutra.tS || sutra.t || sutra.id;
  const title = `${titleZh}（${sutra.id}）— CBETA 大藏经原典`;
  const spaUrl = `${CANONICAL_ORIGIN}/?sutra=${encodeURIComponent(sutra.id)}`;
  const lines = [
    mdHeaderBlock({
      title,
      canonicalUrl,
      spaUrl,
      metadata: [
        ['CBETA ID', sutra.id],
        ['Traditional Title / 原题', sutra.t],
        ['Collection / 藏别', sutra.col],
        ['Volume / 册号', sutra.vol],
        ['Translator / Author', sutra.by],
        ['Canon Division / 部类', buleiMeta ? `[${buleiMeta.nameZh}](${CANONICAL_ORIGIN}/canon/${encodePathSegment(buleiMeta.id)}.md)` : sutra.bulei],
        ['Character Count / 字数', sutra.ch],
        ['Embedded Dhāraṇīs / 陀罗尼数', sutra.dh],
        ['Available Static Translations', Array.isArray(sutra.tr) && sutra.tr.length ? sutra.tr.join(', ') : '28-Language Platform Reader'],
      ],
    }),
    '## TL;DR / 核心摘要',
    '',
    tldrZh || '',
    '',
    tldrEn || '',
    '',
  ];

  const meritsMd = mdMeritsBlock(meritProfile, 12);
  if (meritsMd) lines.push(meritsMd);

  if (cbetaText && Array.isArray(cbetaText.paragraphs) && cbetaText.paragraphs.length > 0) {
    lines.push('## CBETA 原典正文节选 · Primary-Source Scripture Text', '');
    const slice = cbetaText.paragraphs.slice(0, 40);
    for (const para of slice) {
      if (!Array.isArray(para) || para.length < 2) continue;
      const [kind, text] = para;
      const clean = String(text || '').trim();
      if (!clean) continue;
      if (kind === 'h') lines.push(`### ${clean}`, '');
      else if (kind === 'd') lines.push(`> **【陀罗尼 / Dhāraṇī】** ${clean}`, '');
      else lines.push(clean, '');
    }
    if (cbetaText.paragraphs.length > 40) {
      lines.push(`*… 显示前 40 段（全经共 ${cbetaText.paragraphs.length} 段），请前往交互式阅读器查看全经与 28 语白话对照：${spaUrl}*`, '');
    }
  }

  if (cbetaText && Array.isArray(cbetaText.dharani) && cbetaText.dharani.length > 0) {
    lines.push('## 经中所含陀罗尼 · Embedded Dhāraṇīs', '');
    for (const d of cbetaText.dharani.slice(0, 15)) {
      lines.push(`- **${d.title || '陀罗尼'}**: ${d.text || ''}${d.iast ? ` (*${d.iast}*)` : ''}${d.siddham ? ` (${d.siddham})` : ''}`);
    }
    lines.push('');
  }

  if (relatedSutras.length > 0) {
    lines.push('## 同部类相关经典 · Related Sutras', '');
    for (const rs of relatedSutras) {
      lines.push(`- [${rs.tS || rs.t} (${rs.id})](${CANONICAL_ORIGIN}/sutra/${encodePathSegment(rs.id)}.md)${rs.by ? ` — ${rs.by}` : ''}`);
    }
    lines.push('');
  }

  lines.push(mdCitationFooter(title, canonicalUrl));
  return lines.join('\n');
}

export function renderSutraHubMarkdown({ canonicalUrl, sutras = [], totalSutras = 5017, buleiList = [], page = 1 }) {
  const title = `CBETA 汉文大藏经全藏索引（${totalSutras} 部经典）`;
  const lines = [
    mdHeaderBlock({
      title,
      canonicalUrl,
      spaUrl: `${CANONICAL_ORIGIN}/?tab=canon-library`,
      metadata: [
        ['Total CBETA Sutras', totalSutras],
        ['Canon Divisions / 部类', buleiList.length || 21],
        ['Page', page],
      ],
    }),
    '## 二十一部类索引 · 21 Canon Divisions',
    '',
  ];
  for (const b of buleiList) {
    lines.push(`- [${b.nameZh || b.labelZh} (${b.nameEn || b.id})](${CANONICAL_ORIGIN}/canon/${encodePathSegment(b.id)}.md) — ${b.sutraCount ?? ''} 部`);
  }
  lines.push('', '## 经典目录 · Scripture Directory', '', '| CBETA ID | 经名 | 译者 / 作者 | 字数 | 功德摘要 |', '|---|---|---|---:|---|');
  for (const s of sutras) {
    lines.push(
      `| [${mdCell(s.id)}](${CANONICAL_ORIGIN}/sutra/${encodePathSegment(s.id)}.md) | ${mdCell(s.tS || s.t)} | ${mdCell(s.by)} | ${s.ch || 0} | ${mdCell(s.ms)} |`
    );
  }
  lines.push('', mdCitationFooter(title, canonicalUrl));
  return lines.join('\n');
}

export function renderTopicDetailMarkdown({
  topic,
  canonicalUrl,
  relatedSutras = [],
  relatedDharanis = [],
  relatedMerits = [],
}) {
  const title = `${topic.titleZh} — ${topic.titleEn}`;
  const groupInfo = TOPIC_GROUP_META[topic.group] || { zh: topic.group, en: topic.group };
  const lines = [
    mdHeaderBlock({
      title,
      canonicalUrl,
      spaUrl: `${CANONICAL_ORIGIN}/?search=${encodeURIComponent(topic.titleZh)}`,
      metadata: [
        ['Traditional Title', topic.titleTrad],
        ['Pillar / 专题归属', `${groupInfo.zh} (${groupInfo.en})`],
        ['Sanskrit', topic.sanskritTerm],
        ['Pāli', topic.paliTerm],
        ['Tibetan', topic.tibetanTerm],
        ['Authority References', Array.isArray(topic.sameAs) ? topic.sameAs.join(', ') : ''],
      ],
    }),
    '## TL;DR / 核心摘要',
    '',
    topic.tldrZh || '',
    '',
    topic.tldrEn || '',
    '',
    '## 学术综述 · Scholarly Overview',
    '',
    topic.overviewZh || '',
    '',
    topic.overviewEn || '',
    '',
  ];

  if (Array.isArray(topic.keyPointsZh) && topic.keyPointsZh.length > 0) {
    lines.push('## 核心要点 · Key Takeaways', '');
    topic.keyPointsZh.forEach((p, idx) => {
      const en = topic.keyPointsEn?.[idx];
      lines.push(`- **${p}**${en ? ` — ${en}` : ''}`);
    });
    lines.push('');
  }

  if (Array.isArray(topic.comparisonRows) && topic.comparisonRows.length > 0) {
    lines.push('## 名相与多语对照表 · Comparative Table', '');
    lines.push('| 项目 | 梵/巴 (Sanskrit/Pāli) | 汉译与义理 | English | 注记 |');
    lines.push('|---|---|---|---|---|');
    for (const r of topic.comparisonRows) {
      lines.push(
        `| ${mdCell(r.label)} | ${mdCell(r.sanskrit)} | ${mdCell(r.chinese)} | ${mdCell(r.english)} | ${mdCell(r.note)} |`
      );
    }
    lines.push('');
  }

  if (relatedSutras.length > 0) {
    lines.push('## 相关原典大藏经 · Related CBETA Sutras', '');
    for (const s of relatedSutras) {
      lines.push(`- [${s.tS || s.t || s.id} (${s.id})](${CANONICAL_ORIGIN}/sutra/${encodePathSegment(s.id)}.md)`);
    }
    lines.push('');
  }

  if (relatedDharanis.length > 0) {
    lines.push('## 相关陀罗尼与真言 · Related Dhāraṇīs', '');
    for (const d of relatedDharanis) {
      lines.push(`- [${d.titleZh || d.slug}${d.titleSkt ? ` · ${d.titleSkt}` : ''}](${CANONICAL_ORIGIN}/dharani/${encodePathSegment(d.slug)}.md)`);
    }
    lines.push('');
  }

  if (Array.isArray(topic.relatedGlossaryTerms) && topic.relatedGlossaryTerms.length > 0) {
    lines.push('## 相关佛学辞典词条 · Related Glossary Terms', '');
    lines.push(
      topic.relatedGlossaryTerms
        .map((t) => `[${t}](${CANONICAL_ORIGIN}/glossary/${encodePathSegment(t)}.md)`)
        .join(' · '),
      ''
    );
  }

  if (relatedMerits.length > 0) {
    lines.push('## 相关原典功德分类 · Related Merit Categories', '');
    for (const m of relatedMerits) {
      lines.push(`- [${m.titleZh} (${m.tagZh})](${CANONICAL_ORIGIN}/merits/${encodePathSegment(m.slug)}.md)`);
    }
    lines.push('');
  }

  const faqMd = mdFaqBlock(topic.faq);
  if (faqMd) lines.push(faqMd);

  lines.push(mdCitationFooter(title, canonicalUrl));
  return lines.join('\n');
}

export function renderTopicHubMarkdown({ canonicalUrl, topics = [] }) {
  const title = '泛佛教权威专题知识库（36 大核心专题）· Pan-Buddhist Topical Authority Hubs';
  const lines = [
    mdHeaderBlock({
      title,
      canonicalUrl,
      spaUrl: `${CANONICAL_ORIGIN}/?tab=buddhist-ai`,
      metadata: [['Total Pillar Hubs', topics.length]],
    }),
  ];
  for (const [groupKey, meta] of Object.entries(TOPIC_GROUP_META)) {
    const groupTopics = topics.filter((t) => t.group === groupKey);
    if (groupTopics.length === 0) continue;
    lines.push(`## ${meta.zh} · ${meta.en}`, '');
    for (const t of groupTopics) {
      lines.push(`- **[${t.titleZh} — ${t.titleEn}](${CANONICAL_ORIGIN}/topic/${encodePathSegment(t.slug)}.md)**: ${t.tldrZh}`);
    }
    lines.push('');
  }
  lines.push(mdCitationFooter(title, canonicalUrl));
  return lines.join('\n');
}

export function renderGlossaryDetailMarkdown({ term, canonicalUrl, relatedTerms = [] }) {
  const title = [term.iast, term.zh, term.en].filter(Boolean).join(' · ');
  const lines = [
    mdHeaderBlock({
      title,
      canonicalUrl,
      spaUrl: `${CANONICAL_ORIGIN}/?search=${encodeURIComponent(term.iast || term.zh || term.slug)}`,
      metadata: [
        ['Slug', term.slug],
        ['IAST', term.iast],
        ['Siddhaṃ / 悉昙', term.siddham],
        ['Devanāgarī / 天城文', term.deva],
        ['IPA', term.ipa],
        ['Chinese / 汉译', term.zh],
        ['English', term.en],
        ['Tibetan / 藏文', term.tibetan],
        ['Category', term.category],
        ['Source / 出处', term.source],
      ],
    }),
    '## TL;DR / 词条释义',
    '',
    term.definition || `${term.iast || term.slug}（汉译：${term.zh || '—'}；English: ${term.en || '—'}）收录于梵音宝典梵汉藏英佛学辞典。`,
    '',
  ];
  if (Array.isArray(term.refs) && term.refs.length > 0) {
    lines.push('## 原典与文献参引 · References', '');
    for (const r of term.refs) lines.push(`- ${r}`);
    lines.push('');
  }
  if (relatedTerms.length > 0) {
    lines.push('## 相关词条 · Related Terms', '');
    for (const rt of relatedTerms) {
      lines.push(`- [${[rt.iast, rt.zh].filter(Boolean).join(' · ')}](${CANONICAL_ORIGIN}/glossary/${encodePathSegment(rt.slug)}.md)`);
    }
    lines.push('');
  }
  lines.push(mdCitationFooter(title, canonicalUrl));
  return lines.join('\n');
}

export function renderGlossaryHubMarkdown({ canonicalUrl, totalTerms = 37062, featured = [], page = 1 }) {
  const title = `梵汉藏英佛学辞典与梵文词根库（${totalTerms} 词条）`;
  const lines = [
    mdHeaderBlock({
      title,
      canonicalUrl,
      spaUrl: `${CANONICAL_ORIGIN}/?tab=phonetics-academy`,
      metadata: [
        ['Total Terms', totalTerms],
        ['Page', page],
      ],
    }),
    '| 梵文 IAST | 悉昙 Siddhaṃ | 天城文 | 汉译 | English | 藏文 | 链接 |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const t of featured) {
    lines.push(
      `| ${mdCell(t.iast)} | ${mdCell(t.siddham)} | ${mdCell(t.deva)} | ${mdCell(t.zh)} | ${mdCell(t.en)} | ${mdCell(t.tibetan)} | [${mdCell(t.slug)}](${CANONICAL_ORIGIN}/glossary/${encodePathSegment(t.slug)}.md) |`
    );
  }
  lines.push('', mdCitationFooter(title, canonicalUrl));
  return lines.join('\n');
}

export function renderMeritsCategoryMarkdown({ category, canonicalUrl, sampleQuotes = [] }) {
  const title = `${category.titleZh}（${category.tagZh}）— ${category.titleEn}`;
  const lines = [
    mdHeaderBlock({
      title,
      canonicalUrl,
      spaUrl: `${CANONICAL_ORIGIN}/?tab=canon-library&merit=${encodeURIComponent(category.tagZh)}`,
      metadata: [
        ['Merit Tag / 功德分类', category.tagZh],
        ['Verified Scriptures & Dhāraṇīs', category.totalCount],
        ['Verification Spec', 'MERIT-SPEC v4.0'],
      ],
    }),
    '## TL;DR / 核心摘要',
    '',
    category.summaryZh || '',
    '',
    category.summaryEn || '',
    '',
  ];
  if (sampleQuotes.length > 0) {
    lines.push('## 原典逐字核验经证精选 · Verified Verbatim CBETA Quotes', '');
    for (const q of sampleQuotes) {
      lines.push(`> 「${q.quote}」`);
      lines.push(`> — [${q.sutraTitle} (${q.sutraId})](${CANONICAL_ORIGIN}/sutra/${encodePathSegment(q.sutraId)}.md)${q.sourceRef ? ` · ${q.sourceRef}` : ''}`, '');
    }
  }
  if (Array.isArray(category.topSutras) && category.topSutras.length > 0) {
    lines.push('## 核心原典大藏经 · Top Verified Sutras', '', '| CBETA ID | 经名 | 译者 | 经证数 | 功德摘要 |', '|---|---|---|---:|---|');
    for (const s of category.topSutras) {
      lines.push(
        `| [${mdCell(s.id)}](${CANONICAL_ORIGIN}/sutra/${encodePathSegment(s.id)}.md) | ${mdCell(s.titleZh)} | ${mdCell(s.byline)} | ${s.quoteCount || 0} | ${mdCell(s.summaryZh)} |`
      );
    }
    lines.push('');
  }
  if (Array.isArray(category.topDharanis) && category.topDharanis.length > 0) {
    lines.push('## 核心陀罗尼与真言 · Top Verified Dhāraṇīs', '', '| 咒名 | 梵文 IAST | 经证数 | 功德摘要 |', '|---|---|---:|---|');
    for (const d of category.topDharanis) {
      const ref = d.slug || d.id;
      lines.push(
        `| [${mdCell(d.titleZh)}](${CANONICAL_ORIGIN}/dharani/${encodePathSegment(ref)}.md) | ${mdCell(d.titleSkt)} | ${d.quoteCount || 0} | ${mdCell(d.summaryZh)} |`
      );
    }
    lines.push('');
  }
  lines.push(mdCitationFooter(title, canonicalUrl));
  return lines.join('\n');
}

export function renderMeritsHubMarkdown({ canonicalUrl, categories = [], stats = {} }) {
  const title = '佛教原典功德百科索引库 · MERIT-SPEC v4.0 Buddhist Merits Encyclopedia';
  const lines = [
    mdHeaderBlock({
      title,
      canonicalUrl,
      spaUrl: `${CANONICAL_ORIGIN}/?tab=canon-library`,
      metadata: [
        ['Total Verified Quotes', stats.verifiedQuoteCount || stats.totalMeritQuotes || 152410],
        ['Verified Texts', stats.withMeritsCount || stats.totalVerifiedMeritTexts || 3969],
        ['Specification', 'MERIT-SPEC v4.0'],
      ],
    }),
    '## 八大原典功德分类 · 8 Canonical Merit Categories',
    '',
    '| 功德类别 | 标签 | English | 收录典籍数 | 链接 |',
    '|---|---|---|---:|---|',
  ];
  for (const c of categories) {
    lines.push(
      `| ${mdCell(c.titleZh)} | ${mdCell(c.tagZh)} | ${mdCell(c.titleEn)} | ${c.totalCount || 0} | [${mdCell(c.slug)}](${CANONICAL_ORIGIN}/merits/${encodePathSegment(c.slug)}.md) |`
    );
  }
  lines.push('', mdCitationFooter(title, canonicalUrl));
  return lines.join('\n');
}

export function renderCanonBuleiMarkdown({ bulei, sutras = [], totalCount = 0, canonicalUrl, page = 1 }) {
  const title = `CBETA 大藏经 · ${bulei.nameZh || bulei.labelZh} (${bulei.nameEn || bulei.id})`;
  const lines = [
    mdHeaderBlock({
      title,
      canonicalUrl,
      spaUrl: `${CANONICAL_ORIGIN}/?tab=canon-library`,
      metadata: [
        ['Division ID', bulei.id],
        ['Total Sutras in Division', totalCount],
        ['Page', page],
      ],
    }),
    '## TL;DR / 部类概述',
    '',
    bulei.descriptionZh || `收录 CBETA 大藏经「${bulei.nameZh || bulei.labelZh}」共 ${totalCount} 部经典。`,
    '',
    '| CBETA ID | 经名 | 译者/作者 | 字数 | 陀罗尼 | 功德摘要 |',
    '|---|---|---|---:|---:|---|',
  ];
  for (const s of sutras) {
    lines.push(
      `| [${mdCell(s.id)}](${CANONICAL_ORIGIN}/sutra/${encodePathSegment(s.id)}.md) | ${mdCell(s.tS || s.t)} | ${mdCell(s.by)} | ${s.ch || 0} | ${s.dh || 0} | ${mdCell(s.ms)} |`
    );
  }
  lines.push('', mdCitationFooter(title, canonicalUrl));
  return lines.join('\n');
}

export function renderCanonHubMarkdown({ canonicalUrl, buleiList = [], totalSutras = 5017 }) {
  const title = `CBETA 汉文大藏经二十一部类总目（${totalSutras} 部经典）`;
  const lines = [
    mdHeaderBlock({
      title,
      canonicalUrl,
      spaUrl: `${CANONICAL_ORIGIN}/?tab=canon-library`,
      metadata: [['Total Sutras', totalSutras], ['Divisions', buleiList.length]],
    }),
    '| 部类 | English | 经典数 | 说明 | 链接 |',
    '|---|---|---:|---|---|',
  ];
  for (const b of buleiList) {
    lines.push(
      `| ${mdCell(b.nameZh || b.labelZh)} | ${mdCell(b.nameEn || b.id)} | ${b.sutraCount || 0} | ${mdCell(b.descriptionZh)} | [${mdCell(b.id)}](${CANONICAL_ORIGIN}/canon/${encodePathSegment(b.id)}.md) |`
    );
  }
  lines.push('', mdCitationFooter(title, canonicalUrl));
  return lines.join('\n');
}

export function renderDatabaseDetailMarkdown({ db, canonicalUrl }) {
  const title = `${db.nameZh} — ${db.nameEn}`;
  const lines = [
    mdHeaderBlock({
      title,
      canonicalUrl,
      spaUrl: `${CANONICAL_ORIGIN}/?tab=hub&db=${encodeURIComponent(db.id)}`,
      metadata: [
        ['Database ID', db.id],
        ['Tier', db.tier],
        ['Region / 地区', db.region],
        ['Total Entries', db.count],
        ['Chantable 48kHz Sanskrit Entries', db.chantableCount],
        ['Official Website', db.officialUrl],
      ],
    }),
    '## 数据库学术特色 · Scope & Focus',
    '',
    db.focusZh || '',
    '',
  ];
  if (Array.isArray(db.sampleEntries) && db.sampleEntries.length > 0) {
    const isCbetaCanon = db.id === 'cbeta_canon';
    lines.push('## 代表性收录文献 · Sample Entries', '', '| 文献标题 | 梵文 IAST | 经号 | 链接 |', '|---|---|---|---|');
    for (const e of db.sampleEntries) {
      const ref = isCbetaCanon ? e.id : e.slug || e.id;
      const targetUrl = isCbetaCanon
        ? `${CANONICAL_ORIGIN}/sutra/${encodePathSegment(e.id)}.md`
        : `${CANONICAL_ORIGIN}/dharani/${encodePathSegment(ref)}.md`;
      lines.push(
        `| ${mdCell(e.titleZh)} | ${mdCell(e.titleSkt)} | ${mdCell(e.taishoNo)} | [${mdCell(ref)}](${targetUrl}) |`
      );
    }
    lines.push('');
  }
  lines.push(mdCitationFooter(title, canonicalUrl));
  return lines.join('\n');
}

export function renderDatabasesHubMarkdown({ canonicalUrl, databases = [] }) {
  const title = '全球 30 大国际佛典与写本数据库联盟 · 30 Global Buddhist Manuscript Databases';
  const lines = [
    mdHeaderBlock({
      title,
      canonicalUrl,
      spaUrl: `${CANONICAL_ORIGIN}/?tab=hub`,
      metadata: [['Total Databases', databases.length]],
    }),
    '| ID | 数据库名称 | Tier | 地区 | 条目数 | 可跟诵 | 链接 |',
    '|---|---|---|---|---:|---:|---|',
  ];
  for (const d of databases) {
    lines.push(
      `| ${mdCell(d.id)} | ${mdCell(d.nameZh)} (${mdCell(d.nameEn)}) | ${mdCell(d.tier)} | ${mdCell(d.region)} | ${d.count || 0} | ${d.chantableCount || 0} | [${mdCell(d.id)}](${CANONICAL_ORIGIN}/databases/${encodePathSegment(d.id)}.md) |`
    );
  }
  lines.push('', mdCitationFooter(title, canonicalUrl));
  return lines.join('\n');
}

export function renderStaticPageMarkdown({ slug, page, canonicalUrl, spaUrl, faqs = [], seedSyllables = [], stats = {} }) {
  const title = [page?.titleZh, page?.titleEn].filter(Boolean).join(' — ') || slug;
  const lines = [
    mdHeaderBlock({
      title,
      canonicalUrl,
      spaUrl,
      metadata: [
        ['Platform Corpus', `${stats.totalDharanis || 14522} Dhāraṇīs · ${stats.totalSutras || 5017} CBETA Sutras · ${stats.totalMeritQuotes || 152410} Verified Merit Quotes`],
      ],
    }),
    '## TL;DR / 核心摘要',
    '',
    page?.tldrZh || page?.descriptionZh || '',
    '',
    page?.tldrEn || page?.descriptionEn || '',
    '',
  ];

  if (Array.isArray(page?.sections)) {
    for (const sec of page.sections) {
      lines.push(`## ${[sec.headingZh, sec.headingEn].filter(Boolean).join(' · ')}`, '');
      if (sec.bodyZh) lines.push(sec.bodyZh, '');
      if (sec.bodyEn) lines.push(sec.bodyEn, '');
      if (Array.isArray(sec.bulletsZh) && sec.bulletsZh.length) {
        sec.bulletsZh.forEach((b, i) => {
          const en = sec.bulletsEn?.[i];
          lines.push(`- ${b}${en ? ` (${en})` : ''}`);
        });
        lines.push('');
      }
    }
  }

  if (slug === 'phonetics' && Array.isArray(seedSyllables) && seedSyllables.length > 0) {
    lines.push('## 十二根本密教种子字表 · 12 Curated Bīja Seed Syllables', '');
    lines.push('| 悉昙 Siddhaṃ | 天城文 | IAST | IPA | 唐译古音 | 现代拼读 | 本尊与部族 | 空海 T84 释义 |');
    lines.push('|---|---|---|---|---|---|---|---|');
    for (const b of seedSyllables) {
      lines.push(
        `| ${mdCell(b.siddham)} | ${mdCell(b.devanagari)} | ${mdCell(b.iast)} | ${mdCell(b.ipa)} | ${mdCell(b.tangChinese)} | ${mdCell(b.modernPhonetic)} | ${mdCell(b.deity)} | ${mdCell(b.kukaiT84Note || b.aksaraMukhaMeaning)} |`
      );
    }
    lines.push('');
  }

  const faqList = slug === 'faq' ? faqs : page?.faq || [];
  const faqMd = mdFaqBlock(faqList);
  if (faqMd) lines.push(faqMd);

  lines.push(mdCitationFooter(title, canonicalUrl));
  return lines.join('\n');
}

export function renderNotFoundMarkdown({ title = 'Not Found (404)', message = 'Resource not found.', canonicalUrl }) {
  return [
    `# ${title}`,
    '',
    message,
    '',
    `- Home: ${CANONICAL_ORIGIN}/`,
    `- Dhāraṇī Directory: ${CANONICAL_ORIGIN}/dharani.md`,
    `- CBETA Sutras: ${CANONICAL_ORIGIN}/sutra.md`,
    `- Pan-Buddhist Topics: ${CANONICAL_ORIGIN}/topic.md`,
    `- LLMs Index: ${CANONICAL_ORIGIN}/llms.txt`,
    `- Canonical: ${canonicalUrl}`,
    '',
  ].join('\n');
}

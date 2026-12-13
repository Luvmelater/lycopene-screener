// Present the detector's whole-plate statistics without reclassifying colonies.
(() => {
  'use strict';
  const {significanceText} = globalThis.ColonyResults || require('./results.js');

  function pText(p) {
    if (!Number.isFinite(p)) return 'p —';
    return p < 0.0001 ? 'p < 0.0001' : 'p = ' + p.toFixed(4);
  }

  function takeaway(c, colonies, stats, screening) {
    if (stats.n < screening.minN) return `仅检出 ${stats.n} 颗，不足 ${screening.minN} 颗，暂不判断显著性。`;
    if (c.score === stats.median) return '红度与整皿中位数相同，差异未显著。';
    const above = c.score > stats.median;
    // Compare strictly, including ties in the denominator only. Rank also
    // breaks ties by spatial ID, so it cannot supply this percentage.
    let count = 0;
    for (const {score} of colonies) {
      if (Number.isFinite(score) && (above ? score < c.score : score > c.score)) count++;
    }
    const percent = (100 * count / stats.n).toFixed(1);
    const share = percent === '100.0' ? '超过 99.9%' : '约 ' + percent + '%';
    const label = c.significance === 'normal' ? '差异未显著' : significanceText(c);
    return `红度${above ? '高于' : '低于'}本皿${share} 的菌落，${label}。`;
  }

  function histogram(colonies, stats, screening) {
    const {n, median, sigma} = stats;
    if (!n) return null;
    const gap = n >= screening.minN ? Math.max(screening.minGap, screening.minZ * sigma) : null;
    const scores = colonies.map(c => c.score).filter(Number.isFinite);
    // Leave space beyond both cutoffs, even when neither tail has a hit.
    let min = median - (gap ?? 0), max = median + (gap ?? 0);
    for (const score of scores) {
      min = Math.min(min, score);
      max = Math.max(max, score);
    }
    const padding = Math.max(0.5, (max - min) * 0.1);
    min -= padding;
    max += padding;
    const position = score => (score - min) / (max - min);
    const bins = Array(Math.min(36, Math.max(9, Math.ceil(2 * Math.sqrt(n))))).fill(0);
    for (const score of scores) bins[Math.floor(position(score) * bins.length)]++;
    return {bins, min, max, position, lower: gap == null ? null : median - gap,
      upper: gap == null ? null : median + gap};
  }

  function chart(colonies, stats, selected, screening) {
    const data = histogram(colonies, stats, screening);
    if (!data) return '<p class="noDistribution">未检出菌落，暂无红度分布。</p>';
    const {bins, min, max, position, lower, upper} = data;
    const peak = Math.max(...bins);
    const pct = fraction => (fraction * 100).toFixed(4) + '%';
    const x = score => pct(position(score));
    const line = (cls, score) => `<line class="${cls}" x1="${x(score)}" x2="${x(score)}" y1="16" y2="96"/>`;
    const bars = bins.map((count, i) => {
      if (!count) return '';
      const h = Math.max(1, 80 * count / peak);
      return `<rect class="bin" x="${pct((i + 0.04) / bins.length)}" width="${pct(0.92 / bins.length)}" y="${96-h}" height="${h}"><title>${count} 颗</title></rect>`;
    }).join('');
    const zones = lower == null ? '' : `
      <rect class="whiteZone" y="16" width="${x(lower)}" height="80"/>
      <rect class="redZone" x="${x(upper)}" y="16" width="${pct(1-position(upper))}" height="80"/>`;
    const cutoffs = lower == null ? '' : line('whiteCut', lower) + line('redCut', upper);
    const mark = selected.score;
    const middle = stats.median.toFixed(2);
    const tails = lower == null ? '' : `显著偏白 ≤ ${lower.toFixed(2)}，显著偏红 ≥ ${upper.toFixed(2)}，`;
    return `<figcaption><b>整皿红度分布 · ${stats.n} 颗</b><span>当前 ${mark.toFixed(2)} 分</span></figcaption>
      <div class="plot">
        <span class="peak">${peak}颗</span><span class="zero">0</span>
        <svg width="100%" height="118" role="img" aria-label="横轴为校正红度，柱高为菌落数。中位数 ${middle}，${tails}当前菌落红度 ${mark.toFixed(2)}。">
          ${zones}
          <line class="gridline" x2="100%" y1="16" y2="16"/>
          ${bars}
          <line class="axis" x2="100%" y1="96" y2="96"/>
          ${line('pinStem', mark)}
          ${cutoffs}
          ${line('median', stats.median)}
          <circle class="pin" cx="${x(mark)}" cy="10" r="5"/>
          <text y="112">${min.toFixed(1)}</text>
          <text x="50%" y="112" text-anchor="middle">校正红度（分）</text>
          <text x="100%" y="112" text-anchor="end">${max.toFixed(1)}</text>
        </svg>
      </div>
      <div class="plotKey">
        ${lower == null ? '' : `<span class="whiteCut">显著偏白<b>≤ ${lower.toFixed(2)}</b></span>`}
        <span class="median">中位数<b>${middle}</b></span>
        ${upper == null ? '' : `<span class="redCut">显著偏红<b>≥ ${upper.toFixed(2)}</b></span>`}
      </div>`;
  }

  const api = {pText, takeaway, histogram, chart};
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.ColonyDistribution = api;
})();

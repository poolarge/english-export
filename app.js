<script>
(function() {
'use strict';

var dictCache = new Map();
var pendingFetches = new Map();
var activePopover = null;
var popoverHideTimer = null;
var DICT_API = 'https://api.dictionaryapi.dev/api/v2/entries/en/';
var CAMBRIDGE_BASE = 'https://dictionary.cambridge.org/dictionary/english/';
var FETCH_TIMEOUT_MS = 6000;

// ── API ──

function parseDictResponse(data) {
  if (!Array.isArray(data) || data.length === 0) return null;
  var entry = data[0];
  var audioUrl = '';
  var phonetics = entry.phonetics || [];
  for (var i = 0; i < phonetics.length; i++) {
    if (phonetics[i].audio && phonetics[i].audio.trim()) {
      audioUrl = phonetics[i].audio;
      break;
    }
  }
  var meanings = (entry.meanings || []).map(function(m) {
    return {
      partOfSpeech: m.partOfSpeech || '',
      definitions: (m.definitions || []).map(function(d) {
        return { definition: d.definition || '', example: d.example || '' };
      })
    };
  });
  return {
    word: entry.word || '',
    phonetic: entry.phonetic || (phonetics.length > 0 ? (phonetics[0].text || '') : ''),
    audioUrl: audioUrl,
    meanings: meanings
  };
}

async function fetchDefinition(word) {
  if (dictCache.has(word)) return dictCache.get(word);
  if (pendingFetches.has(word)) return pendingFetches.get(word);

  var controller = new AbortController();
  var timer = setTimeout(function() { controller.abort(); }, FETCH_TIMEOUT_MS);

  var promise = (async function() {
    try {
      var resp = await fetch(DICT_API + encodeURIComponent(word), { signal: controller.signal });
      if (!resp.ok) { dictCache.set(word, null); return null; }
      var data = await resp.json();
      if (data && data.title === 'No Definitions Found') { dictCache.set(word, null); return null; }
      var parsed = parseDictResponse(data);
      dictCache.set(word, parsed);
      return parsed;
    } catch (err) {
      if (err.name !== 'AbortError') console.warn('Dict fetch error for', word, ':', err.message);
      dictCache.set(word, null);
      return null;
    } finally {
      clearTimeout(timer);
      pendingFetches.delete(word);
    }
  })();

  pendingFetches.set(word, promise);
  return promise;
}

// ── Escape ──

function esc(s) {
  if (!s) return '';
  var div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
}

function escId(s) {
  return s.replace(/[^a-zA-Z0-9_-]/g, '_').substring(0, 50);
}

// ── Popover HTML ──

function buildPopoverHTML(wordData, cacheData) {
  var bodyHTML = '';
  if (!cacheData || !cacheData.meanings || cacheData.meanings.length === 0) {
    bodyHTML = '<div class="popover-error">Definition not found in dictionary.</div>';
  } else {
    var maxMeanings = 3;
    for (var i = 0; i < Math.min(cacheData.meanings.length, maxMeanings); i++) {
      var m = cacheData.meanings[i];
      bodyHTML += '<div class="popover-pos">' + esc(m.partOfSpeech) + '</div>';
      var maxDefs = 3;
      for (var j = 0; j < Math.min(m.definitions.length, maxDefs); j++) {
        var d = m.definitions[j];
        bodyHTML += '<div class="popover-def"><span class="def-num">' + (j+1) + '.</span>';
        bodyHTML += esc(d.definition);
        if (d.example) {
          bodyHTML += '<span class="def-example">"' + esc(d.example) + '"</span>';
        }
        bodyHTML += '</div>';
      }
    }
  }

  var audioHTML = '';
  if (cacheData && cacheData.audioUrl) {
    audioHTML = '<button class="speaker-btn" data-audio="' + esc(cacheData.audioUrl) + '">\uD83D\uDD0A</button>';
  } else if ('speechSynthesis' in window) {
    audioHTML = '<button class="speaker-btn" data-tts="' + esc(wordData.correct) + '">\uD83D\uDD0A</button>';
  }

  var phonetic = (cacheData && cacheData.phonetic) ? cacheData.phonetic : '';

  return [
    '<div class="popover-header">',
      '<span class="popover-word">' + esc(wordData.correct) + '</span>',
      '<span class="popover-ipa">' + esc(phonetic) + '</span>',
    '</div>',
    '<div class="popover-body">' + bodyHTML + '</div>',
    '<div class="popover-footer">',
      audioHTML,
      '<a class="popover-cambridge" href="' + CAMBRIDGE_BASE + encodeURIComponent(wordData.correct)
        + '" target="_blank" rel="noopener">Cambridge \u2197</a>',
    '</div>'
  ].join('');
}

function buildLoadingHTML() {
  return '<div class="popover-loading"><span class="spinner"></span>Looking up...</div>';
}

// ── Popover Positioning ──

function positionPopover(popover, anchorEl) {
  var anchorRect = anchorEl.getBoundingClientRect();
  var popRect = popover.getBoundingClientRect();
  var viewW = window.innerWidth;
  var viewH = window.innerHeight;

  var left = anchorRect.left + anchorRect.width / 2 - popRect.width / 2;
  left = Math.max(8, Math.min(left, viewW - popRect.width - 8));

  var spaceAbove = anchorRect.top;
  var spaceBelow = viewH - anchorRect.bottom;
  var top, arrowClass;

  if (spaceAbove > popRect.height + 12 || spaceAbove > spaceBelow) {
    top = anchorRect.top - popRect.height - 10 + window.scrollY;
    arrowClass = 'arrow-bottom';
  } else {
    top = anchorRect.bottom + 10 + window.scrollY;
    arrowClass = 'arrow-top';
  }

  popover.style.left = left + 'px';
  popover.style.top = top + 'px';
  popover.className = 'corr-popover visible ' + arrowClass;
}

// ── Popover Lifecycle ──

async function showPopover(anchorEl, wordData) {
  destroyPopover(true);

  var popover = document.createElement('div');
  popover.className = 'corr-popover';
  popover.innerHTML = buildLoadingHTML();
  popover.addEventListener('mouseenter', cancelHideTimer);
  popover.addEventListener('mouseleave', scheduleHide);
  document.body.appendChild(popover);
  activePopover = popover;

  positionPopover(popover, anchorEl);

  var cacheData = await fetchDefinition(wordData.correct);

  if (activePopover !== popover) return;

  popover.innerHTML = buildPopoverHTML(wordData, cacheData);
  bindPopupSpeaker(popover);

  positionPopover(popover, anchorEl);

  requestAnimationFrame(function() {
    popover.classList.add('visible');
  });
}

function scheduleHide() {
  cancelHideTimer();
  popoverHideTimer = setTimeout(function() { destroyPopover(false); }, 250);
}

function cancelHideTimer() {
  if (popoverHideTimer) { clearTimeout(popoverHideTimer); popoverHideTimer = null; }
}

function destroyPopover(immediate) {
  cancelHideTimer();
  if (activePopover) {
    if (immediate) {
      activePopover.remove();
      activePopover = null;
    } else {
      var p = activePopover;
      p.classList.remove('visible');
      setTimeout(function() {
        if (activePopover === p) { p.remove(); activePopover = null; }
      }, 180);
    }
  }
}

// ── Speaker ──

function bindPopupSpeaker(popover) {
  var btn = popover.querySelector('.speaker-btn');
  if (!btn) return;
  btn.addEventListener('click', function(e) {
    e.stopPropagation();
    var audioUrl = btn.getAttribute('data-audio');
    var ttsWord = btn.getAttribute('data-tts');
    if (audioUrl) {
      var a = new Audio(audioUrl);
      a.play().catch(function(err) { console.warn('Audio play failed:', err.message); });
    } else if (ttsWord && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(ttsWord);
      u.lang = 'en-US'; u.rate = 0.85;
      window.speechSynthesis.speak(u);
    }
  });
}

// ── Summary Table ──

function buildSummaryTable(corrections, vocab) {
  var hasCorr = corrections && corrections.length > 0;
  var hasVocab = vocab && vocab.length > 0;
  if (!hasCorr && !hasVocab) return;

  if (hasCorr) {
    var seen = new Set();
    var unique = [];
    for (var i = 0; i < corrections.length; i++) {
      var key = corrections[i].correct.toLowerCase();
      if (!seen.has(key)) { seen.add(key); unique.push(corrections[i]); }
    }

    var section = document.createElement('div');
    section.className = 'summary-section';
    section.innerHTML = '<h2 class="summary-title">Corrections</h2>';

    var table = document.createElement('table');
    table.className = 'summary-table';
    table.innerHTML = [
      '<thead><tr>',
        '<th>Wrong</th><th>Correct</th><th>Phonetic</th><th>POS</th><th>Definition</th><th></th>',
      '</tr></thead>',
      '<tbody id="summary-tbody"></tbody>'
    ].join('');
    section.appendChild(table);
    document.body.appendChild(section);

    var tbody = section.querySelector('#summary-tbody');
    for (var i = 0; i < unique.length; i++) {
      var c = unique[i];
      var row = document.createElement('tr');
      var cid = escId('c-' + c.correct);
      row.innerHTML = [
        '<td class="col-wrong">' + esc(c.wrong) + '</td>',
        '<td class="col-correct">',
          '<a class="dict-link" href="' + CAMBRIDGE_BASE + encodeURIComponent(c.correct)
            + '" target="_blank" rel="noopener">' + esc(c.correct) + '</a>',
        '</td>',
        '<td class="col-ipa" id="s-ipa-' + cid + '"><span class="cell-na">--</span></td>',
        '<td class="col-pos" id="s-pos-' + cid + '"><span class="cell-na">--</span></td>',
        '<td class="col-def" id="s-def-' + cid + '"><span class="cell-na">--</span></td>',
        '<td class="col-audio" id="s-audio-' + cid + '"></td>'
      ].join('');
      tbody.appendChild(row);
    }
    lazyFillSummary(unique, 'c-');
  }

  if (hasVocab) {
    var vseen = new Set();
    var vunique = [];
    for (var i = 0; i < vocab.length; i++) {
      var vkey = vocab[i].word.toLowerCase();
      if (!vseen.has(vkey)) { vseen.add(vkey); vunique.push(vocab[i]); }
    }

    var vsection = document.createElement('div');
    vsection.className = 'summary-section';
    vsection.innerHTML = '<h2 class="summary-title">Vocabulary</h2>';

    var vtable = document.createElement('table');
    vtable.className = 'summary-table';
    vtable.innerHTML = [
      '<thead><tr>',
        '<th>Word</th><th>Context</th><th>Phonetic</th><th>POS</th><th>Definition</th><th></th>',
      '</tr></thead>',
      '<tbody id="vocab-tbody"></tbody>'
    ].join('');
    vsection.appendChild(vtable);
    document.body.appendChild(vsection);

    var vtbody = vsection.querySelector('#vocab-tbody');
    for (var i = 0; i < vunique.length; i++) {
      var v = vunique[i];
      var row = document.createElement('tr');
      var vid = escId('v-' + v.word);
      row.innerHTML = [
        '<td class="col-word">',
          '<a class="vocab-link" href="' + CAMBRIDGE_BASE + encodeURIComponent(v.word)
            + '" target="_blank" rel="noopener">' + esc(v.word) + '</a>',
        '</td>',
        '<td class="col-context">' + esc(v.context || '') + '</td>',
        '<td class="col-ipa" id="s-ipa-' + vid + '"><span class="cell-na">--</span></td>',
        '<td class="col-pos" id="s-pos-' + vid + '"><span class="cell-na">--</span></td>',
        '<td class="col-def" id="s-def-' + vid + '"><span class="cell-na">--</span></td>',
        '<td class="col-audio" id="s-audio-' + vid + '"></td>'
      ].join('');
      vtbody.appendChild(row);
    }
    lazyFillSummary(vunique, 'v-');
  }
}

async function lazyFillSummary(items, prefix) {
  prefix = prefix || '';
  for (var i = 0; i < items.length; i++) {
    var c = items[i];
    var word = c.correct || c.word;
    var data = await fetchDefinition(word);
    if (!data) continue;

    var cid = escId(prefix + word);
    var ipaCell = document.getElementById('s-ipa-' + cid);
    var posCell = document.getElementById('s-pos-' + cid);
    var defCell = document.getElementById('s-def-' + cid);
    var audioCell = document.getElementById('s-audio-' + cid);

    if (ipaCell && data.phonetic) {
      ipaCell.textContent = data.phonetic;
      ipaCell.classList.remove('cell-na');
    }
    if (posCell && data.meanings && data.meanings.length > 0) {
      posCell.textContent = data.meanings[0].partOfSpeech;
      posCell.classList.remove('cell-na');
    }
    if (defCell && data.meanings && data.meanings.length > 0) {
      var def = data.meanings[0].definitions[0];
      if (def) {
        defCell.textContent = def.definition.length > 120
          ? def.definition.substring(0, 117) + '...'
          : def.definition;
        defCell.classList.remove('cell-na');
      }
    }
    if (audioCell) {
      if (data.audioUrl) {
        var btn = document.createElement('button');
        btn.className = 'speaker-btn';
        btn.textContent = '\uD83D\uDD0A';
        btn.addEventListener('click', function(url) {
          return function(e) { e.stopPropagation(); var a = new Audio(url); a.play(); };
        }(data.audioUrl));
        audioCell.appendChild(btn);
      } else if ('speechSynthesis' in window) {
        var btn2 = document.createElement('button');
        btn2.className = 'speaker-btn';
        btn2.textContent = '\uD83D\uDD0A';
        btn2.addEventListener('click', function(word) {
          return function(e) {
            e.stopPropagation();
            window.speechSynthesis.cancel();
            var u = new SpeechSynthesisUtterance(word);
            u.lang = 'en-US'; u.rate = 0.85;
            window.speechSynthesis.speak(u);
          };
        }(word));
        audioCell.appendChild(btn2);
      }
    }

    await new Promise(function(r) { setTimeout(r, 400); });
  }
}

// ── Init ──

function init() {
  var corrections = [];
  var vocabulary = [];

  var corrEl = document.getElementById('corrections-data');
  if (corrEl) {
    try { corrections = JSON.parse(corrEl.textContent.trim()); }
    catch (e) { console.warn('Failed to parse corrections data:', e.message); }
    if (!Array.isArray(corrections)) corrections = [];
  }

  var vocabEl = document.getElementById('vocabulary-data');
  if (vocabEl) {
    try { vocabulary = JSON.parse(vocabEl.textContent.trim()); }
    catch (e) { console.warn('Failed to parse vocabulary data:', e.message); }
    if (!Array.isArray(vocabulary)) vocabulary = [];
  }

  if (corrections.length === 0 && vocabulary.length === 0) return;

  // Attach popover listeners to correction words
  var links = document.querySelectorAll('.corr-word');
  links.forEach(function(link) {
    var correct = link.getAttribute('data-correct');
    var wrong = link.getAttribute('data-wrong') || '';
    var respelling = link.getAttribute('data-respelling') || '';
    if (!correct) return;
    var wordData = { correct: correct, wrong: wrong, respelling: respelling };
    link.addEventListener('mouseenter', function(e) {
      cancelHideTimer();
      showPopover(link, wordData);
    });
    link.addEventListener('mouseleave', function(e) { scheduleHide(); });
  });

  // Attach popover listeners to vocabulary words
  var vlinks = document.querySelectorAll('.vocab-word');
  vlinks.forEach(function(link) {
    var word = link.getAttribute('data-word');
    var context = link.getAttribute('data-context') || '';
    if (!word) return;
    var wordData = { correct: word, wrong: '', respelling: '' };
    link.addEventListener('mouseenter', function(e) {
      cancelHideTimer();
      showPopover(link, wordData);
    });
    link.addEventListener('mouseleave', function(e) { scheduleHide(); });
  });

  buildSummaryTable(corrections, vocabulary);

  document.addEventListener('click', function(e) {
    if (activePopover && !activePopover.contains(e.target)
        && !e.target.closest('.corr-word')
        && !e.target.closest('.vocab-word')) {
      destroyPopover(true);
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

})();
</script>

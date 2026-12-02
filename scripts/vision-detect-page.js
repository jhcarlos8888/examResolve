/**
 * Detección programática de contenido visual relevante para una pregunta.
 *
 * Este archivo se carga con `--init-script` en Playwright MCP y define
 * `window.__examVisionDetect([root])`. El agente lo invoca con
 * `browser_evaluate` sobre la pregunta actual; `scripts/vision-detect.mjs`
 * lo inyecta de nuevo cuando la pestaña ya estaba abierta (`--current`).
 *
 * Reglas de seguridad: solo se recorren iframes same-origin accesibles por
 * `contentDocument`. Un iframe cross-origin o aislado se reporta como
 * inaccesible; nunca se intenta eludir el aislamiento del navegador.
 *
 * La misma función se usa en las pruebas locales, así que no hay dos
 * implementaciones divergentes.
 */
(function () {
  const w = /** @type {any} */ (window);
  const VERSION = 3;
  if (typeof w.__examVisionDetect === 'function' && Number(w.__examVisionVersion || 0) >= VERSION) return;
  w.__examVisionVersion = VERSION;

  const QUESTION_SELECTOR = [
    '.question', '.quiz-question', '.question-card', '.question-item', '.q',
    '[data-question]', '[data-pregunta]', '.pregunta',
    '[class*="question"]', '[id*="question"]', '[class*="pregunta"]', '[id*="pregunta"]',
    'fieldset', '[role="radiogroup"]', '[role="group"]',
  ].join(',');
  const OPTION_SELECTOR = [
    'label', '[role="radio"]', '[role="checkbox"]', '[role="option"]',
    '[class*="option"]', '[class*="answer"]', '[class*="respuesta"]',
  ].join(',');
  const CHROME_SELECTOR = 'header, nav, footer, [role="banner"], [role="navigation"], [role="contentinfo"]';
  const DECORATIVE_NAME = /(^|[\s_.-])(logo|avatar|icon|brand|sprite|emoji|bullet|spacer|tracking|pixel|favicon)([\s_.-]|$)/i;
  const MAX_FRAME_DEPTH = 6;

  function viewOf(node) {
    const doc = node.ownerDocument || node;
    return /** @type {any} */ (doc.defaultView || w);
  }

  function textOf(el) {
    const value = (el.getAttribute && (el.getAttribute('alt') || el.getAttribute('aria-label') || el.getAttribute('title'))) || '';
    return String(value).replace(/\s+/g, ' ').trim();
  }

  function captionOf(el) {
    const figure = el.closest && el.closest('figure');
    const caption = figure && figure.querySelector('figcaption');
    return caption ? String(caption.textContent || '').replace(/\s+/g, ' ').trim() : '';
  }

  function sourceOf(el) {
    const any = /** @type {any} */ (el);
    const raw = any.currentSrc || any.src || el.getAttribute('src') || el.getAttribute('data-src') || '';
    return String(raw);
  }

  function fileNameOf(src, doc) {
    try {
      const url = new URL(src, doc.baseURI || location.href);
      return decodeURIComponent(url.pathname.split('/').pop() || '');
    } catch {
      return '';
    }
  }

  function isVisible(el) {
    const view = viewOf(el);
    const style = view.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  }

  function escape(value) {
    return w.CSS && w.CSS.escape ? w.CSS.escape(value) : String(value);
  }

  function selectorHint(el) {
    if (el.id) return '#' + escape(el.id);
    const parts = [];
    let node = el;
    for (let depth = 0; node && node.nodeType === 1 && depth < 3; depth += 1) {
      let part = node.tagName.toLowerCase();
      if (node.id) {
        parts.unshift('#' + escape(node.id));
        break;
      }
      const classes = String(node.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 2);
      if (classes.length) part += '.' + classes.map((c) => escape(c)).join('.');
      const parent = node.parentElement;
      if (parent) {
        const siblings = Array.prototype.filter.call(parent.children, (child) => child.tagName === node.tagName);
        if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')';
      }
      parts.unshift(part);
      node = node.parentElement;
    }
    return parts.join(' > ');
  }

  function inQuestionContext(el) {
    if (el.closest(QUESTION_SELECTOR)) return true;
    if (el.closest(CHROME_SELECTOR)) return false;
    return Boolean(el.closest('form, main, [role="main"]'));
  }

  function canvasHasPixels(canvas) {
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      const width = canvas.width;
      const height = canvas.height;
      if (!width || !height) return false;
      const data = ctx.getImageData(0, 0, width, height).data;
      const first = [data[0], data[1], data[2], data[3]];
      for (let i = 4; i < data.length; i += 4 * 13) {
        if (data[i] !== first[0] || data[i + 1] !== first[1] || data[i + 2] !== first[2] || data[i + 3] !== first[3]) {
          return true;
        }
      }
      return false;
    } catch {
      return null;
    }
  }

  function svgShapeCount(svg) {
    return svg.querySelectorAll('path, circle, rect, line, polygon, polyline, text, ellipse').length;
  }

  function candidateFor(el, forcedCategory, forcedSrc, frameLabel) {
    const tag = String(el.tagName || '').toLowerCase();
    const rect = el.getBoundingClientRect();
    const style = viewOf(el).getComputedStyle(el);
    const doc = el.ownerDocument;
    const alt = textOf(el);
    const caption = captionOf(el);
    const src = forcedSrc || sourceOf(el);
    const fileName = fileNameOf(src, doc);
    const classesAndId = String(el.getAttribute('class') || '') + ' ' + String(el.id || '') + ' ' + alt + ' ' + fileName;
    const inOption = Boolean(el.closest(OPTION_SELECTOR));
    const inQuestion = inQuestionContext(el);
    const inChrome = Boolean(el.closest(CHROME_SELECTOR));
    const ariaHidden = el.getAttribute('aria-hidden') === 'true' || el.getAttribute('hidden') !== null;
    const role = String(el.getAttribute('role') || '').toLowerCase();
    const declaredIllegible = el.getAttribute('data-exam-visual') === 'illegible';
    const declaredDynamic = el.getAttribute('data-dynamic') === 'true';
    const picture = el.closest('picture');
    const hasSrcset = Boolean(el.getAttribute('srcset') || (picture && picture.querySelector('source[srcset]')));
    const lazy = String(el.getAttribute('loading') || '').toLowerCase() === 'lazy';
    const tiny = rect.width < 24 || rect.height < 24;
    const branded = DECORATIVE_NAME.test(classesAndId);
    const area = Math.round(rect.width * rect.height);

    let category = forcedCategory || 'image';
    if (inOption && (tag === 'img' || tag === 'picture' || tag === 'svg' || tag === 'input')) category = 'option-image';
    if (tag === 'svg' && category !== 'option-image') category = 'svg';
    if (tag === 'canvas' && category !== 'option-image') category = 'canvas';
    if ((tag === 'object' || tag === 'embed') && category !== 'option-image') category = 'diagram';
    if (forcedCategory === 'background') category = 'background';
    const nameHint = /(chart|graph|diagram|grafico|gráfico|plot|tabla|table|mapa|map|figura|figure)/i.test(classesAndId);
    const subtype = nameHint ? 'graphic' : category;

    const decorativeReason = ariaHidden || role === 'presentation' || role === 'none'
      ? 'aria-hidden/role decorativo'
      : inChrome && !inOption
        ? 'fuera del área de pregunta (header/nav/footer)'
        : branded && !inOption
          ? 'nombre de logo/icono/avatar'
          : tiny && !inOption && !caption && !alt
            ? 'demasiado pequeño y sin texto alternativo'
            : '';
    const isDecorative = Boolean(decorativeReason);
    const isRelevant = !isDecorative && (inOption || inQuestion || area >= 4096 || caption.length > 0 || alt.length >= 8);

    let confidence = 0.55;
    if (inOption) confidence = 0.95;
    else if (inQuestion && (caption || alt)) confidence = 0.9;
    else if (area >= 4096) confidence = 0.82;
    else if (nameHint) confidence = 0.75;
    if (declaredIllegible) confidence = Math.min(confidence, 0.35);

    return {
      tag,
      category,
      subtype,
      frame: frameLabel || 'top',
      selector: selectorHint(el),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      area,
      alt,
      title: String(el.getAttribute('title') || ''),
      caption,
      src: src.slice(0, 240),
      fileName,
      inQuestion,
      inOption,
      inChrome,
      isVisible: true,
      isDecorative,
      decorativeReason,
      isRelevant,
      confidence,
      declaredIllegible,
      declaredDynamic,
      hasSrcset,
      lazy,
      style: { display: style.display, visibility: style.visibility, opacity: style.opacity },
      canvasNonBlank: tag === 'canvas' ? canvasHasPixels(el) : null,
      svgShapes: tag === 'svg' ? svgShapeCount(el) : 0,
    };
  }

  function backgroundCandidates(scope) {
    const found = [];
    const nodes = scope.querySelectorAll(
      '[style*="background-image"], [class*="chart"], [class*="graph"], [class*="diagram"], [class*="figure"], [class*="image"]',
    );
    Array.prototype.forEach.call(nodes, (el) => {
      if (!isVisible(el)) return;
      const bg = viewOf(el).getComputedStyle(el).backgroundImage || '';
      if (!bg || bg === 'none' || !bg.includes('url(')) return;
      const match = bg.match(/url\((['"]?)(.*?)\1\)/);
      if (!match) return;
      found.push({ el, src: match[2] });
    });
    return found;
  }

  /**
   * Recorre el documento y sus iframes accesibles. Un iframe cuyo
   * `contentDocument` no es legible se registra como inaccesible y no se
   * intenta ninguna técnica de evasión.
   */
  function collectRegions(scope, label, out, depth) {
    const node = scope;
    if (!node) return;
    const doc = node.nodeType === 9 ? node : node.ownerDocument;
    if (!doc) return;
    out.regions.push({ doc, scope: node, label: label });
    if (depth >= MAX_FRAME_DEPTH) {
      out.inaccessible.push({ label, src: '', reason: 'profundidad máxima de frames alcanzada' });
      return;
    }
    const iframes = node.querySelectorAll('iframe, frame');
    Array.prototype.forEach.call(iframes, (frame, index) => {
      const src = String(frame.getAttribute('src') || '');
      const frameLabel = label + ' > iframe[' + (frame.id || frame.getAttribute('name') || index) + ']';
      let inner = null;
      try {
        inner = /** @type {any} */ (frame).contentDocument;
      } catch {
        inner = null;
      }
      if (!inner) {
        out.inaccessible.push({
          label: frameLabel,
          src: src.slice(0, 200),
          reason: 'iframe inaccesible (cross-origin, aislado o todavía sin cargar)',
        });
        return;
      }
      collectRegions(inner, frameLabel, out, depth + 1);
    });
  }

  function visibleQuestionContainers(region) {
    const all = region.scope.querySelectorAll(QUESTION_SELECTOR);
    const matches = [];
    Array.prototype.forEach.call(all, (el) => {
      if (!isVisible(el)) return;
      const ancestor = el.parentElement && el.parentElement.closest(QUESTION_SELECTOR);
      if (ancestor && region.scope.contains(ancestor)) return;
      matches.push(el);
    });
    return matches;
  }

  function regionOf(regions, el) {
    return regions.find((region) => region.scope === el || region.scope.contains(el)) || null;
  }

  function findSelector(regions, selector) {
    for (const region of regions) {
      try {
        const el = region.scope.querySelector(selector);
        if (el) return { el, region };
      } catch {
        return null;
      }
    }
    return null;
  }

  const EMPTY_RESULT = () => ({
    version: VERSION,
    status: 'ok',
    url: location.href,
    title: document.title,
    hasRelevantVisual: false,
    recommendedModel: 'textual',
    confidence: 0,
    categories: [],
    counts: {
      img: 0, picture: 0, svg: 0, canvas: 0, object: 0,
      background: 0, optionImages: 0, relevant: 0, decorative: 0, dynamic: 0, ignored: 0,
    },
    relevant: [],
    decorative: [],
    reasons: [],
    dynamicSources: [],
  });

  function frameSummary(regions, inaccessible) {
    return {
      inspected: regions.length,
      inaccessible: inaccessible.length,
      details: inaccessible,
      urls: regions.map((region) => String((region.doc && region.doc.URL) || '')),
    };
  }

  w.__examVisionDetect = function (rootArgument) {
    const result = EMPTY_RESULT();
    const tree = { regions: [], inaccessible: [] };
    collectRegions(document, 'top', tree, 0);

    let scopeRoot = null;
    let scopeMode = 'document';
    let scopeSelector = '';

    if (rootArgument !== undefined && rootArgument !== null && rootArgument !== '') {
      let found = null;
      if (typeof rootArgument === 'string') {
        found = findSelector(tree.regions, rootArgument);
        if (found) scopeSelector = rootArgument;
      } else if (rootArgument.nodeType === 1 || rootArgument.nodeType === 9) {
        const region = rootArgument.nodeType === 1 ? regionOf(tree.regions, rootArgument) : null;
        found = { el: rootArgument, region };
        scopeSelector = rootArgument.nodeType === 1 ? selectorHint(rootArgument) : '';
      }
      if (!found) {
        result.status = 'unknown';
        result.recommendedModel = 'unknown';
        result.confidence = 0;
        result.scope = { mode: 'selector', selector: String(rootArgument), scoped: false, questionCandidates: 0 };
        result.reasons.push('el contenedor indicado no existe en la página ni en sus iframes accesibles');
        result.frames = frameSummary(tree.regions, tree.inaccessible);
        return result;
      }
      const el = /** @type {any} */ (found.el);
      const tag = String(el.tagName || '').toLowerCase();
      if (tag === 'iframe' || tag === 'frame') {
        // El selector apunta al propio iframe: se analiza su documento.
        let inner = null;
        try { inner = el.contentDocument; } catch { inner = null; }
        if (!inner) {
          result.status = 'unknown';
          result.recommendedModel = 'unknown';
          result.confidence = 0;
          result.scope = { mode: 'frame', selector: scopeSelector, scoped: false, questionCandidates: 0 };
          result.frames = {
            inspected: 0,
            inaccessible: tree.inaccessible.length + 1,
            details: tree.inaccessible.concat([{ label: scopeSelector, src: '', reason: 'iframe inaccesible' }]),
            urls: [],
          };
          result.reasons.push('el iframe indicado no es accesible: no se puede clasificar la pregunta');
          return result;
        }
        scopeRoot = inner;
        scopeMode = 'frame';
      } else {
        scopeRoot = el;
        scopeMode = 'selector';
      }
    } else {
      const candidates = [];
      tree.regions.forEach((region) => visibleQuestionContainers(region).forEach((el) => candidates.push(el)));
      if (candidates.length > 1) {
        result.status = 'ambiguous';
        result.recommendedModel = 'unknown';
        result.confidence = 0;
        result.scope = { mode: 'question', selector: '', scoped: false, questionCandidates: candidates.length };
        result.questionSelectors = candidates.map((el) => {
          const region = regionOf(tree.regions, el);
          return (region && region.label !== 'top' ? region.label + ' :: ' : '') + selectorHint(el);
        });
        result.frames = frameSummary(tree.regions, tree.inaccessible);
        result.reasons.push(
          'hay ' + candidates.length + ' preguntas visibles; indica el contenedor concreto para no mezclar imágenes de otras preguntas',
        );
        return result;
      }
      if (candidates.length === 1) {
        scopeRoot = candidates[0];
        scopeMode = 'question';
        scopeSelector = selectorHint(candidates[0]);
      }
    }

    let regions;
    let inaccessible;
    if (scopeRoot) {
      const sub = { regions: [], inaccessible: [] };
      const label = scopeRoot.nodeType === 9 ? 'frame' : (regionOf(tree.regions, scopeRoot) || { label: 'top' }).label;
      collectRegions(scopeRoot, label, sub, 0);
      regions = sub.regions;
      inaccessible = sub.inaccessible;
    } else {
      regions = tree.regions;
      inaccessible = tree.inaccessible;
    }

    result.scope = { mode: scopeMode, selector: scopeSelector, scoped: Boolean(scopeRoot), questionCandidates: scopeRoot ? 1 : 0 };
    result.frames = frameSummary(regions, inaccessible);

    const previous = w.__examVisionSeen || (w.__examVisionSeen = Object.create(null));
    const candidates = [];
    regions.forEach((region) => {
      Array.prototype.forEach.call(
        region.scope.querySelectorAll('img, svg, canvas, object, embed, input[type="image"]'),
        (el) => {
          if (!isVisible(el)) {
            result.counts.ignored += 1;
            return;
          }
          candidates.push(candidateFor(el, undefined, undefined, region.label));
        },
      );
      backgroundCandidates(region.scope).forEach(({ el, src }) => {
        result.counts.background += 1;
        candidates.push(candidateFor(el, 'background', src, region.label));
      });
      result.counts.img += region.scope.querySelectorAll('img').length;
      result.counts.picture += region.scope.querySelectorAll('picture').length;
      result.counts.svg += region.scope.querySelectorAll('svg').length;
      result.counts.canvas += region.scope.querySelectorAll('canvas').length;
      result.counts.object += region.scope.querySelectorAll('object, embed').length;
    });

    candidates.forEach((candidate) => {
      const key = candidate.frame + '|' + candidate.selector;
      const current = candidate.src;
      if (current) {
        if (previous[key] && previous[key] !== current) {
          candidate.dynamic = true;
          result.dynamicSources.push({ selector: key, from: previous[key], to: current });
        }
        previous[key] = current;
      }
      if (candidate.declaredDynamic || candidate.hasSrcset || candidate.lazy) candidate.dynamic = true;
      if (candidate.dynamic) result.counts.dynamic += 1;

      if (candidate.isRelevant) {
        result.relevant.push(candidate);
        if (candidate.category === 'option-image') result.counts.optionImages += 1;
      } else {
        result.decorative.push(candidate);
      }
    });

    // Con un contenedor de pregunta explícito, lo visual del resto de la
    // página se reporta como decorativo/fuera de alcance: nunca se mezcla con
    // la pregunta actual. Las regiones que ya forman parte del ámbito (por
    // ejemplo, el documento de un iframe dentro del contenedor) no se vuelven
    // a barrer: sus elementos ya se clasificaron arriba y duplicarlos en
    // `decorative` contaminaría los conteos y los motivos que recibe el agente.
    // Si el ámbito es un documento completo (iframe indicado directamente) no
    // hay «resto de la página» que separar y el barrido no aplica.
    if (scopeRoot && scopeRoot.nodeType === 1) {
      const scopeOwner = scopeRoot.ownerDocument;
      const scopedDocs = new Set(regions.map((region) => region.doc));
      tree.regions.forEach((region) => {
        if (scopedDocs.has(region.doc) && region.doc !== scopeOwner) return;
        Array.prototype.forEach.call(
          region.scope.querySelectorAll('img, svg, canvas, object, embed, input[type="image"]'),
          (el) => {
            if (!isVisible(el)) return;
            if (scopeRoot.contains(el)) return;
            const outside = candidateFor(el, undefined, undefined, region.label);
            outside.isRelevant = false;
            outside.outsideScope = true;
            outside.decorativeReason = outside.decorativeReason || 'fuera del contenedor de la pregunta';
            result.decorative.push(outside);
          },
        );
      });
    }

    result.counts.relevant = result.relevant.length;
    result.counts.decorative = result.decorative.length;
    result.categories = Array.from(new Set(result.relevant.map((c) => c.category)));
    result.hasRelevantVisual = result.relevant.length > 0;

    if (result.hasRelevantVisual) {
      result.recommendedModel = 'visual';
      const confidences = result.relevant.map((c) => c.confidence);
      result.confidence = Math.round((confidences.reduce((a, b) => a + b, 0) / confidences.length) * 100) / 100;
      result.reasons.push(result.relevant.length + ' elemento(s) visual(es) relevante(s) en el contenedor analizado');
      if (result.counts.optionImages > 0) result.reasons.push('las opciones de respuesta incluyen imágenes');
      if (result.categories.includes('canvas')) result.reasons.push('hay un canvas con contenido dibujado');
      if (result.categories.includes('svg')) result.reasons.push('hay un SVG inline relevante');
      if (result.counts.dynamic > 0) result.reasons.push('se detectó contenido visual dinámico');
      if (result.relevant.some((c) => c.declaredIllegible)) result.reasons.push('hay una imagen marcada como ilegible: no adivines');
      if (result.frames.inaccessible > 0) {
        result.reasons.push('hay frames no inspeccionados: el inventario puede estar incompleto');
        result.confidence = Math.min(result.confidence, 0.8);
      }
      return result;
    }

    if (result.frames.inaccessible > 0) {
      result.status = 'unknown';
      result.recommendedModel = 'unknown';
      result.confidence = 0.2;
      result.reasons.push(
        'no se encontró contenido visual, pero ' + result.frames.inaccessible +
        ' frame(s) no son inspeccionables; no se puede afirmar que la pregunta sea textual',
      );
      return result;
    }

    result.status = 'ok';
    result.recommendedModel = 'textual';
    result.confidence = result.scope.scoped ? 0.9 : 0.7;
    result.reasons.push(
      result.scope.scoped
        ? 'el contenedor de la pregunta fue inspeccionado y no tiene imágenes, SVG ni canvas relevantes'
        : 'se inspeccionó la página completa (sin contenedor de pregunta reconocible) y no hay visuales relevantes',
    );
    if (result.counts.decorative > 0) {
      result.reasons.push(result.counts.decorative + ' elemento(s) visual(es) descartado(s) por ser decorativo o estar fuera de la pregunta');
    }
    return result;
  };
})();

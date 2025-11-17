import { test as base, Locator, Page, Frame } from '@playwright/test';
import { createCopilot } from '@copilot-bridge/sdk';
import { distance } from 'fastest-levenshtein';
import { createConsola } from 'consola';

// Create a custom consola instance with SelfHeal tag
const logger = createConsola({
  level: 4, // 0: fatal, 1: error, 2: warn, 3: info, 4: debug
}).withTag('SelfHeal');

type LocatorMeta =
  | {
      method: 'getByRole';
      role: Parameters<Page['getByRole']>[0];
      options?: Parameters<Page['getByRole']>[1];
    }
  | {
      method: 'getByText';
      text: Parameters<Page['getByText']>[0];
      options?: Parameters<Page['getByText']>[1];
    }
  | {
      method: 'getByLabel';
      text: Parameters<Page['getByLabel']>[0];
      options?: Parameters<Page['getByLabel']>[1];
    }
  | {
      method: 'getByPlaceholder';
      text: Parameters<Page['getByPlaceholder']>[0];
      options?: Parameters<Page['getByPlaceholder']>[1];
    }
  | {
      method: 'getByTestId';
      testId: Parameters<Page['getByTestId']>[0];
    }
  | {
      method: 'locator';
      selector: Parameters<Page['locator']>[0];
      options?: Parameters<Page['locator']>[1];
    }
  | undefined;

export const test = base.extend({
  page: async ({ page }, use) => {
    // Helper function to wrap a locator with self-healing capabilities
    const wrapLocator = (loc: Locator, selectorInfo: string, meta?: LocatorMeta): Locator => {
      logger.debug(`Locator created for selector: ${selectorInfo}`);
      (loc as any).__selectorMeta = meta;

      const originalClick = loc.click.bind(loc);

      loc.click = async (options?: any) => {
        const clickOptions = {
          ...options,
          // shorten default wait so we can heal before the whole test times out
          timeout: options?.timeout ?? 5000,
        };

        try {
          return await originalClick(clickOptions);
        } catch (error) {
          logger.warn(`Locator click failed for selector: ${selectorInfo}`);

          // quick self-healing attempt before consulting the LLM
          // const healed = await attemptSelfHeal(
          //   page,
          //   (loc as any).__selectorMeta as LocatorMeta,
          //   clickOptions,
          // );
          // if (healed) {
          //   console.log(`Self-healing click succeeded for selector: ${selectorInfo}`);
          //   return;
          // }

          const healedWithLLM = await attemptLLMHeal({
            page,
            selectorInfo,
            clickOptions,
            originalError: error,
          });

          if (healedWithLLM) {
            logger.success(`LLM healing click succeeded for selector: ${selectorInfo}`);
            return;
          }

          // rethrow so tests still fail (or you can handle it differently)
          throw error;
        }
      };

      return loc;
    };

    // Intercept page.locator
    const originalLocator = page.locator.bind(page);
    page.locator = (selector: string, options?: any): Locator => {
      const loc = originalLocator(selector, options);
      const selectorInfo = (loc as any)._selector ?? selector;
      return wrapLocator(loc, selectorInfo, {
        method: 'locator',
        selector,
        options,
      });
    };

    // Intercept page.getByRole
    const originalGetByRole = page.getByRole.bind(page);
    page.getByRole = (
      role:
        | 'alert'
        | 'alertdialog'
        | 'application'
        | 'article'
        | 'banner'
        | 'blockquote'
        | 'button'
        | 'caption'
        | 'cell'
        | 'checkbox'
        | 'code'
        | 'columnheader'
        | 'combobox'
        | 'complementary'
        | 'contentinfo'
        | 'definition'
        | 'deletion'
        | 'dialog'
        | 'directory'
        | 'document'
        | 'emphasis'
        | 'feed'
        | 'figure'
        | 'form'
        | 'generic'
        | 'grid'
        | 'gridcell'
        | 'group'
        | 'heading'
        | 'img'
        | 'insertion'
        | 'link'
        | 'list'
        | 'listbox'
        | 'listitem'
        | 'log'
        | 'main'
        | 'marquee'
        | 'math'
        | 'meter'
        | 'menu'
        | 'menubar'
        | 'menuitem'
        | 'menuitemcheckbox'
        | 'menuitemradio'
        | 'navigation'
        | 'none'
        | 'note'
        | 'option'
        | 'paragraph'
        | 'presentation'
        | 'progressbar'
        | 'radio'
        | 'radiogroup'
        | 'region'
        | 'row'
        | 'rowgroup'
        | 'rowheader'
        | 'scrollbar'
        | 'search'
        | 'searchbox'
        | 'separator'
        | 'slider'
        | 'spinbutton'
        | 'status'
        | 'strong'
        | 'subscript'
        | 'superscript'
        | 'switch'
        | 'tab'
        | 'table'
        | 'tablist'
        | 'tabpanel'
        | 'term'
        | 'textbox'
        | 'time'
        | 'timer'
        | 'toolbar'
        | 'tooltip'
        | 'tree'
        | 'treegrid'
        | 'treeitem',
      options?: {
        checked?: boolean;
        disabled?: boolean;
        exact?: boolean;
        expanded?: boolean;
        includeHidden?: boolean;
        level?: number;
        name?: string | RegExp;
        pressed?: boolean;
        selected?: boolean;
      },
    ): Locator => {
      const loc = originalGetByRole(role, options);
      console.log('getByRole called with args:', [role, options]);
      const selectorInfo = `getByRole(${role}, ${JSON.stringify(options)})`;
      return wrapLocator(loc, selectorInfo, {
        method: 'getByRole',
        role,
        options,
      });
    };

    // Intercept page.getByText
    const originalGetByText = page.getByText.bind(page);
    page.getByText = (text: string | RegExp, options?: { exact?: boolean }): Locator => {
      const loc = originalGetByText(text, options);
      const selectorInfo = `getByText(${JSON.stringify(text)})`;
      return wrapLocator(loc, selectorInfo, {
        method: 'getByText',
        text,
        options,
      });
    };

    // Intercept page.getByLabel
    const originalGetByLabel = page.getByLabel.bind(page);
    page.getByLabel = (text: string | RegExp, options?: { exact?: boolean }): Locator => {
      const loc = originalGetByLabel(text, options) as Locator;
      const selectorInfo = `getByLabel(${JSON.stringify(text)})`;
      return wrapLocator(loc, selectorInfo, {
        method: 'getByLabel',
        text,
        options,
      });
    };

    // Intercept page.getByPlaceholder
    const originalGetByPlaceholder = page.getByPlaceholder.bind(page);
    page.getByPlaceholder = (text: string | RegExp, options?: { exact?: boolean }): Locator => {
      const loc = originalGetByPlaceholder(text, options);
      const selectorInfo = `getByPlaceholder(${JSON.stringify(text)})`;
      return wrapLocator(loc, selectorInfo, {
        method: 'getByPlaceholder',
        text,
        options,
      });
    };

    // Intercept page.getByTestId
    const originalGetByTestId = page.getByTestId.bind(page);
    page.getByTestId = (testId: string | RegExp): Locator => {
      const loc = originalGetByTestId(testId);
      const selectorInfo = `getByTestId(${JSON.stringify(testId)})`;
      return wrapLocator(loc, selectorInfo, {
        method: 'getByTestId',
        testId,
      });
    };

    await use(page);
  },
});

export const expect = test.expect;

async function attemptLLMHeal(args: {
  page: Page;
  selectorInfo: string;
  clickOptions: any;
  originalError: unknown;
}): Promise<boolean> {
  const html = await safeGetPageContent(args.page);
  if (!html) {
    logger.warn('Skipping LLM healing - page content unavailable');
    return false;
  }

  let selectors: string[] = [];

  try {
    const response = await Promise.race([
      sendToLLMForHealing({
        selector: args.selectorInfo,
        html,
        error: String(args.originalError),
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('LLM healing timeout')), 10000),
      ),
    ]);

    selectors =
      response?.selectors?.filter(
        (selector: string) => typeof selector === 'string' && selector.trim(),
      ) ?? [];
  } catch (healingError) {
    logger.error('LLM healing failed:', String(healingError));
    return false;
  }

  if (!selectors.length) {
    logger.warn('LLM healing returned no selectors');
    return false;
  }

  for (const suggestion of selectors) {
    const locator = buildLocatorFromSuggestion(args.page, suggestion);

    if (!locator) {
      continue;
    }

    try {
      await locator.first().click({
        ...args.clickOptions,
        timeout: args.clickOptions?.timeout ?? 8000,
      });
      logger.success(`LLM healing succeeded using suggestion: ${suggestion}`);
      return true;
    } catch (attemptError) {
      logger.warn(
        `LLM healing attempt failed for suggestion "${suggestion}":`,
        String(attemptError),
      );
    }
  }

  return false;
}

async function attemptSelfHeal(page: Page, meta: LocatorMeta, clickOptions: any): Promise<boolean> {
  if (!meta) {
    return false;
  }

  switch (meta.method) {
    case 'getByRole':
      return attemptRoleSelfHeal(page, meta, clickOptions);
    case 'getByText':
      return attemptTextLike(
        page,
        () => page.getByText(buildLooseRegex(meta.text as string), meta.options),
        meta.text,
        clickOptions,
        'getByText',
      );
    case 'getByLabel':
      return attemptTextLike(
        page,
        () => page.getByLabel(buildLooseRegex(meta.text as string), meta.options),
        meta.text,
        clickOptions,
        'getByLabel',
      );
    case 'getByPlaceholder':
      return attemptTextLike(
        page,
        () => page.getByPlaceholder(buildLooseRegex(meta.text as string), meta.options),
        meta.text,
        clickOptions,
        'getByPlaceholder',
      );
    case 'getByTestId':
      return attemptTestIdLike(page, meta.testId, clickOptions);
    case 'locator':
      return attemptLocatorSelfHeal(page, meta, clickOptions);
    default:
      return false;
  }
}

async function attemptLocatorSelfHeal(
  page: Page,
  meta: Extract<LocatorMeta, { method: 'locator' }>,
  clickOptions: any,
): Promise<boolean> {
  const selector = meta.selector ? String(meta.selector) : '';
  if (!selector) {
    return false;
  }

  const frames = collectFrames(page);
  const piercedSelector = pierceSelector(selector);

  for (const frame of frames) {
    try {
      const loc = frame.locator(piercedSelector, meta.options);
      if ((await loc.count()) === 0) {
        continue;
      }

      await loc.first().click({
        ...clickOptions,
        timeout: clickOptions?.timeout ?? 300000,
      });

      console.log(
        `Self-healing: retrying locator ${selector} using shadow-piercing selector ${piercedSelector} in frame ${frame.url()}`,
      );
      return true;
    } catch (error) {
      console.log(
        `Self-healing locator attempt failed for selector ${selector} in frame ${frame.url()}:`,
        String(error),
      );
    }
  }

  return false;
}

async function attemptRoleSelfHeal(
  page: Page,
  meta: LocatorMeta,
  clickOptions: any,
): Promise<boolean> {
  if (!meta || meta.method !== 'getByRole') {
    return false;
  }

  const originalName = meta.options?.name;
  if (!originalName || typeof originalName !== 'string') {
    return false;
  }

  const bestMatch = await findBestRoleMatch(page, meta.role, originalName, meta.options);
  if (!bestMatch) {
    return false;
  }

  console.log(
    `Self-healing: retrying getByRole('${meta.role}') using closest match "${bestMatch.matchedText}" (distance ${bestMatch.score})`,
  );

  await bestMatch.locator.click({
    ...clickOptions,
    timeout: clickOptions?.timeout ?? 300000,
  });

  return true;
}

async function findBestRoleMatch(
  page: Page,
  role: Parameters<Page['getByRole']>[0],
  originalName: string,
  originalOptions?: Parameters<Page['getByRole']>[1],
): Promise<{ locator: Locator; matchedText: string; score: number } | null> {
  const normalizedTarget = normalizeText(originalName);
  if (!normalizedTarget) {
    return null;
  }

  let bestLocator: Locator | null = null;
  let bestText = '';
  let bestNormalized = '';
  let bestScore = Number.POSITIVE_INFINITY;
  const frames = collectFrames(page);
  const { name: _ignoredName, ...rest } = originalOptions ?? {};

  for (const frame of frames) {
    const roleLocator = frame.getByRole(role, rest as any);
    const count = await roleLocator.count();

    for (let index = 0; index < count; index += 1) {
      const candidate = roleLocator.nth(index);
      const text = await extractLocatorText(candidate);
      const normalized = normalizeText(text);

      if (!normalized) {
        continue;
      }

      const score = levenshtein(normalizedTarget, normalized);
      if (score < bestScore) {
        bestScore = score;
        bestLocator = candidate;
        bestText = text;
        bestNormalized = normalized;
      }
    }
  }

  if (!bestLocator) {
    return null;
  }

  const allowedDistance = Math.max(
    2,
    Math.ceil(Math.min(normalizedTarget.length, bestNormalized.length) * 0.6),
  );

  if (bestScore > allowedDistance) {
    return null;
  }

  return {
    locator: bestLocator,
    matchedText: bestText,
    score: bestScore,
  };
}

async function findBestTextMatch(
  page: Page,
  originalText: string,
): Promise<{ locator: Locator; matchedText: string; score: number } | null> {
  const normalizedTarget = normalizeText(originalText);
  if (!normalizedTarget) {
    return null;
  }

  let bestLocator: Locator | null = null;
  let bestText = '';
  let bestNormalized = '';
  let bestScore = Number.POSITIVE_INFINITY;
  let bestClickable = false;
  const frames = collectFrames(page);
  const maxPerFrame = 300;

  const clickableTags = new Set(['a', 'button', 'summary', 'label', 'input', 'textarea', 'select']);
  const clickableRoles = new Set([
    'link',
    'button',
    'tab',
    'menuitem',
    'option',
    'radio',
    'checkbox',
  ]);

  for (const frame of frames) {
    const candidates = frame.locator(pierceSelector('*'));
    const count = Math.min(await candidates.count(), maxPerFrame);

    for (let index = 0; index < count; index += 1) {
      const candidate = candidates.nth(index);
      const info = await extractLocatorInfo(candidate);
      const text = info.text;
      const normalized = normalizeText(text);

      if (!normalized) {
        continue;
      }

      const score = levenshtein(normalizedTarget, normalized);
      const isClickable = clickableTags.has(info.tag) || clickableRoles.has(info.role);

      const clickableBonus = isClickable && !bestClickable;
      const isBetter =
        score < bestScore ||
        (clickableBonus && score <= bestScore + 12) ||
        (isClickable && bestClickable && score < bestScore);

      if (isBetter) {
        bestScore = score;
        bestLocator = candidate;
        bestText = text;
        bestNormalized = normalized;
        bestClickable = isClickable || bestClickable;
      }
    }
  }

  if (!bestLocator) {
    return null;
  }

  const allowedDistance = Math.max(
    2,
    Math.ceil(Math.max(normalizedTarget.length, bestNormalized.length) * 0.6),
  );

  if (bestScore > allowedDistance) {
    return null;
  }

  return {
    locator: bestLocator,
    matchedText: bestText,
    score: bestScore,
  };
}

async function findBestTestIdMatch(
  page: Page,
  targetTestId: string,
): Promise<{ locator: Locator; matched: string; score: number } | null> {
  const normalizedTarget = normalizeText(targetTestId);
  if (!normalizedTarget) {
    return null;
  }

  const frames = collectFrames(page);
  const maxPerFrame = 300;
  let bestLocator: Locator | null = null;
  let bestTestId = '';
  let bestScore = Number.POSITIVE_INFINITY;
  let bestClickable = false;
  const clickableTags = new Set(['a', 'button', 'summary', 'label', 'input', 'textarea', 'select']);
  const clickableRoles = new Set([
    'link',
    'button',
    'tab',
    'menuitem',
    'option',
    'radio',
    'checkbox',
  ]);

  for (const frame of frames) {
    const candidates = frame.locator(pierceSelector('[data-testid]'));
    const count = Math.min(await candidates.count(), maxPerFrame);

    for (let index = 0; index < count; index += 1) {
      const candidate = candidates.nth(index);
      const value = await candidate.getAttribute('data-testid');
      if (!value) {
        continue;
      }

      const info = await extractLocatorInfo(candidate);
      const normalized = normalizeText(value);
      const score = levenshtein(normalizedTarget, normalized);
      const isClickable = clickableTags.has(info.tag) || clickableRoles.has(info.role);

      const clickableBonus = isClickable && !bestClickable;
      const isBetter = score < bestScore || (clickableBonus && score <= bestScore + 12);

      if (isBetter) {
        bestScore = score;
        bestLocator = candidate;
        bestTestId = value;
        bestClickable = isClickable || bestClickable;
      }
    }
  }

  if (!bestLocator) {
    return null;
  }

  const allowedDistance = Math.max(
    1,
    Math.ceil(Math.max(normalizedTarget.length, bestTestId.length) * 0.7),
  );
  if (bestScore > allowedDistance) {
    return null;
  }

  return { locator: bestLocator, matched: bestTestId, score: bestScore };
}

function collectFrames(page: Page): Frame[] {
  const frames: Frame[] = [];
  const seen = new Set<Frame>();

  const visit = (frame: Frame) => {
    if (seen.has(frame)) {
      return;
    }
    seen.add(frame);
    frames.push(frame);
    for (const child of frame.childFrames()) {
      visit(child);
    }
  };

  visit(page.mainFrame());
  return frames;
}

function pierceSelector(selector: string): string {
  const lower = selector.toLowerCase();
  if (
    selector.startsWith(':light(') ||
    lower.startsWith('xpath=') ||
    lower.startsWith('//') ||
    lower.startsWith('text=')
  ) {
    return selector;
  }
  return `:light(${selector})`;
}

async function extractLocatorInfo(
  locator: Locator,
): Promise<{ text: string; tag: string; role: string }> {
  try {
    return await locator.evaluate(el => {
      const ariaLabel = el.getAttribute('aria-label') || '';
      const labelledBy = el.getAttribute('aria-labelledby') || '';
      const role = el.getAttribute('role') || '';
      const tag = (el as HTMLElement).tagName?.toLowerCase?.() || '';

      const labelledText = labelledBy
        .split(/\s+/)
        .map(id => (id ? document.getElementById(id)?.textContent || '' : ''))
        .join(' ')
        .trim();

      const testId = el.getAttribute('data-testid') || '';
      const nameAttr = el.getAttribute('name') || '';

      const textContent =
        (el as HTMLElement).innerText || el.textContent || nameAttr || testId || '';

      const text = `${ariaLabel} ${labelledText} ${testId} ${nameAttr} ${textContent}`.trim();
      return { text, tag, role };
    });
  } catch (error) {
    console.log('Self-healing: failed to read candidate info', String(error));
    return { text: '', tag: '', role: '' };
  }
}

async function attemptTextLike(
  page: Page,
  buildLocator: (pattern: RegExp) => Locator,
  value: string | RegExp,
  clickOptions: any,
  label: string,
): Promise<boolean> {
  if (typeof value !== 'string') {
    return false;
  }

  const looseRegex = buildLooseRegex(value);
  try {
    await buildLocator(looseRegex)
      .first()
      .click({
        ...clickOptions,
        timeout: clickOptions?.timeout ?? 300000,
      });
    console.log(`Self-healing: retrying ${label} using fuzzy match ${looseRegex}`);
    return true;
  } catch (error) {
    console.log(`Self-healing ${label} fallback failed:`, String(error));
  }

  const bestMatch = await findBestTextMatch(page, value);
  if (!bestMatch) {
    return false;
  }

  console.log(
    `Self-healing: retrying ${label} using closest text "${bestMatch.matchedText}" (distance ${bestMatch.score})`,
  );

  try {
    await bestMatch.locator.click({
      ...clickOptions,
      timeout: clickOptions?.timeout ?? 300000,
    });
    return true;
  } catch (error) {
    console.log(`Self-healing ${label} closest-match click failed:`, String(error));
    return false;
  }
}

async function attemptTestIdLike(
  page: Page,
  testId: string | RegExp,
  clickOptions: any,
): Promise<boolean> {
  if (typeof testId !== 'string') {
    return false;
  }

  const looseRegex = buildLooseRegex(testId);
  try {
    await page
      .getByTestId(looseRegex)
      .first()
      .click({
        ...clickOptions,
        timeout: clickOptions?.timeout ?? 300000,
      });
    console.log(`Self-healing: retrying getByTestId using fuzzy match ${looseRegex}`);
    return true;
  } catch (error) {
    console.log('Self-healing getByTestId fuzzy click failed:', String(error));
  }

  const bestMatch = await findBestTestIdMatch(page, testId);
  if (!bestMatch) {
    return false;
  }

  console.log(
    `Self-healing: retrying getByTestId using closest test id "${bestMatch.matched}" (distance ${bestMatch.score})`,
  );

  try {
    await bestMatch.locator.click({
      ...clickOptions,
      timeout: clickOptions?.timeout ?? 300000,
    });
    return true;
  } catch (error) {
    console.log('Self-healing getByTestId closest-match click failed:', String(error));
    return false;
  }
}

async function extractLocatorText(locator: Locator): Promise<string> {
  try {
    return await locator.evaluate(el => {
      const ariaLabel = el.getAttribute('aria-label') || '';
      const labelledBy = el.getAttribute('aria-labelledby') || '';

      const labelledText = labelledBy
        .split(/\s+/)
        .map(id => (id ? document.getElementById(id)?.textContent || '' : ''))
        .join(' ')
        .trim();

      const textContent =
        (el as HTMLElement).innerText || el.textContent || el.getAttribute('name') || '';

      return `${ariaLabel} ${labelledText} ${textContent}`.trim();
    });
  } catch (error) {
    console.log('Self-healing: failed to read candidate text', String(error));
    return '';
  }
}

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildLooseRegex(value: string): RegExp {
  const normalized = normalizeText(value);
  const patternFromWords = normalized.split(' ').filter(Boolean).join('.*');
  const fallback = escapeRegex(value);
  const pattern = patternFromWords || fallback;
  return new RegExp(pattern, 'i');
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function levenshtein(a: string, b: string): number {
  if (a === b) {
    return 0;
  }

  if (!a.length) {
    return b.length;
  }

  if (!b.length) {
    return a.length;
  }

  const matrix: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array(b.length + 1).fill(0),
  );

  for (let i = 0; i <= a.length; i += 1) {
    matrix[i][0] = i;
  }

  for (let j = 0; j <= b.length; j += 1) {
    matrix[0][j] = j;
  }

  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1, // deletion
        matrix[i][j - 1] + 1, // insertion
        matrix[i - 1][j - 1] + cost, // substitution
      );
    }
  }

  return matrix[a.length][b.length];
}

async function safeGetPageContent(page: Page): Promise<string | null> {
  try {
    await page.waitForLoadState('domcontentloaded', { timeout: 2000 }).catch(() => undefined);

    const frames = collectFrames(page);
    const contents: string[] = [];

    for (const frame of frames) {
      try {
        const content = await frame.content();
        contents.push(`---FRAME: ${frame.url()}---\n${content}`);
      } catch (frameError) {
        logger.warn(`Could not capture content for frame ${frame.url()}:`, String(frameError));
        contents.push(
          `---FRAME: ${frame.url()}---\n[Content unavailable - cross-origin or access denied]`,
        );
      }
    }

    return contents.join('\n\n');
  } catch (contentError) {
    logger.warn('Could not capture page content - page may be closed:', String(contentError));
    return null;
  }
}

function buildLocatorFromSuggestion(page: Page, suggestion: string): Locator | null {
  const sanitized = suggestion
    .trim()
    .replace(/^await\s+/, '')
    .replace(/;$/, '');
  if (!sanitized) {
    return null;
  }

  const match = sanitized.match(
    /^page\.(getByRole|getByText|getByLabel|getByPlaceholder|getByTestId|locator)\(([\s\S]*)\)$/,
  );

  if (!match) {
    logger.debug(`Unsupported LLM locator suggestion "${suggestion}"`);
    return null;
  }

  const [, method, argsSource] = match;

  try {
    const factory = new Function('page', `return page.${method}(${argsSource});`);
    return factory(page) as Locator;
  } catch (error) {
    logger.warn(`Failed to build locator from LLM suggestion "${suggestion}":`, String(error));
    return null;
  }
}

// Helper function to parse LLM response
function parseResponse(response: string): string[] {
  try {
    // Remove markdown code block syntax if present
    let cleanedResponse = response.trim();
    const jsonBlockRegex = /```(?:json)?\s*([\s\S]*?)\s*```/;
    const match = cleanedResponse.match(jsonBlockRegex);

    if (match) {
      cleanedResponse = match[1].trim();
    }

    const parsed = JSON.parse(cleanedResponse);
    return parsed.selectors || [];
  } catch (error) {
    console.error('Failed to parse LLM response:', error);
    console.error('Raw response:', response);
    return [];
  }
}

// your external integration stub
async function sendToLLMForHealing(payload: {
  selector: string;
  html: string;
  error: string;
}): Promise<{ raw: string; selectors: string[] }> {
  const copilot = createCopilot();
  const answer = await copilot.ask(
    `A Playwright test encountered a failure - the locator was unable to locate the element on the page.
    
Failed selector: ${payload.selector}
Error message: ${payload.error}

Page HTML snapshot:
${payload.html}

Analyze the provided HTML and recommend a reliable Playwright locator to target the intended element. Use one of these Playwright Locator API methods:
- page.locator(selector)
- page.getByRole(role, options)
- page.getByText(text)
- page.getByLabel(text)
- page.getByPlaceholder(text)
- page.getByTestId(testId)

Provide only the suggested locator code as a string.`,
    {
      systemPrompt: `You are an expert in Playwright test automation with deep knowledge of creating resilient locators. Examine the HTML structure and error details to recommend the most effective alternative locator.
        
        IMPORTANT: Respond with ONLY raw JSON - do NOT wrap your response in markdown code blocks or backticks.
        
        Include at least three alternative locator options in a "selectors" array.
        
        Example response format (return exactly like this, without \`\`\`json wrapper):
        {
          "selectors": [
            "page.getByRole('button', { name: 'Submit' })",
            "page.locator('button.submit-btn')",
            "page.getByText('Submit')"
          ]
        }`,
    },
  );

  const rawResponse = answer as string;
  const selectors = parseResponse(rawResponse);

  console.log('LLM suggested selectors:', selectors);

  return {
    raw: rawResponse,
    selectors: selectors,
  };
}

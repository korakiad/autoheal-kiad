import { test as base, Locator, Page, Frame, FrameLocator } from '@playwright/test';
import { createCopilot } from '@copilot-bridge/sdk';
import { createConsola } from 'consola';
import * as parse5 from 'parse5';

// Create a custom consola instance with SelfHeal tag
const logger = createConsola({
  level: 3, // 0: fatal, 1: error, 2: warn, 3: info, 4: debug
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

type HealAction =
  | { type: 'click'; options?: Parameters<Locator['click']>[0] }
  | {
      type: 'fill';
      value: Parameters<Locator['fill']>[0];
      options?: Parameters<Locator['fill']>[1];
    };

const isLocatorLike = (candidate: any): candidate is Locator =>
  !!candidate &&
  typeof candidate === 'object' &&
  typeof candidate.click === 'function' &&
  typeof candidate.isVisible === 'function';

const isFrameLocatorLike = (candidate: any): candidate is FrameLocator =>
  !!candidate &&
  typeof candidate === 'object' &&
  typeof candidate.frameLocator === 'function' &&
  typeof candidate.locator === 'function';

export const test = base.extend({
  page: async ({ page }, use) => {
    // Helper function to wrap a locator with self-healing capabilities
    const wrapLocator = (loc: Locator, selectorInfo: string, meta?: LocatorMeta): Locator => {
      logger.debug(`Locator created for selector: ${selectorInfo}`);
      (loc as any).__selectorMeta = meta;

      const originalClick = loc.click.bind(loc);
      const originalFill = loc.fill.bind(loc);

      const runWithHealing = async <T>(action: HealAction, attempt: () => Promise<T>) => {
        // Capture HTML content BEFORE attempting action
        let htmlSnapshot: string | null = null;
        try {
          htmlSnapshot = await safeGetPageContent(page);
        } catch (snapshotError) {
          logger.debug(
            `Could not capture HTML snapshot before ${action.type}:`,
            String(snapshotError),
          );
        }

        try {
          return await attempt();
        } catch (error) {
          logger.warn(`Locator ${action.type} failed for selector: ${selectorInfo}`);

          const healedWithLLM = await attemptLLMHeal({
            page,
            selectorInfo,
            action,
            originalError: error,
            htmlSnapshot, // Pass pre-captured HTML
          });

          if (healedWithLLM) {
            logger.success(`LLM healing ${action.type} succeeded for selector: ${selectorInfo}`);
            return;
          }

          // rethrow so tests still fail (or you can handle it differently)
          throw error;
        }
      };

      const handler: ProxyHandler<Locator> = {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver);

          if (prop === 'click' && typeof value === 'function') {
            return async (options?: Parameters<Locator['click']>[0]) => {
              const clickOptions = {
                ...options,
                // shorten default wait so we can heal before the whole test times out
                timeout: options?.timeout ?? 5000,
              };

              return runWithHealing({ type: 'click', options: clickOptions }, () =>
                originalClick(clickOptions),
              );
            };
          }

          if (prop === 'fill' && typeof value === 'function') {
            return async (
              valueToFill: Parameters<Locator['fill']>[0],
              options?: Parameters<Locator['fill']>[1],
            ) => {
              const fillOptions = {
                ...options,
                timeout: options?.timeout ?? 5000,
              };

              return runWithHealing(
                { type: 'fill', value: valueToFill, options: fillOptions },
                () => originalFill(valueToFill, fillOptions),
              );
            };
          }

          if (typeof value === 'function') {
            return (...args: any[]) => {
              const result = (value as (...args: any[]) => unknown).apply(target, args);
              if (isLocatorLike(result)) {
                const childSelectorInfo = (result as any)._selector ?? selectorInfo;
                const childMeta = (result as any).__selectorMeta ?? meta;
                return wrapLocator(result, childSelectorInfo, childMeta);
              }
              if (isFrameLocatorLike(result)) {
                const childSelectorInfo = `${selectorInfo}.${String(prop)}(..)`;
                return wrapFrameLocator(result, childSelectorInfo);
              }
              return result;
            };
          }

          return value;
        },
      };

      return new Proxy(loc, handler) as Locator;
    };

    const wrapFrameLocator = (frameLoc: FrameLocator, selectorInfo: string): FrameLocator => {
      const handler: ProxyHandler<FrameLocator> = {
        get(target, prop, receiver) {
          const value = Reflect.get(target, prop, receiver);

          if (typeof value === 'function') {
            return (...args: any[]) => {
              const result = (value as (...args: any[]) => unknown).apply(target, args);
              if (isLocatorLike(result)) {
                const childSelectorInfo =
                  (result as any)._selector ?? `${selectorInfo}.${String(prop)}`;
                return wrapLocator(result, childSelectorInfo);
              }
              if (isFrameLocatorLike(result)) {
                const childSelectorInfo = `${selectorInfo}.${String(prop)}(..)`;
                return wrapFrameLocator(result, childSelectorInfo);
              }
              return result;
            };
          }

          return value;
        },
      };

      return new Proxy(frameLoc, handler) as FrameLocator;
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

    // Intercept page.frameLocator to preserve healing through frame chains
    const originalFrameLocator = page.frameLocator.bind(page);
    page.frameLocator = (selector: string, options?: any): FrameLocator => {
      const frameLoc = originalFrameLocator(selector, options);
      const selectorInfo = `frameLocator(${JSON.stringify(selector)})`;
      return wrapFrameLocator(frameLoc, selectorInfo);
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

// NOTE: Local self-healing logic has been removed in favor of LLM-based healing.
// This architectural decision was made to improve maintainability and leverage flexible, AI-driven locator suggestions.
// Future maintainers: All healing attempts now rely solely on LLM responses.

async function attemptLLMHeal(args: {
  page: Page;
  selectorInfo: string;
  action: HealAction;
  originalError: unknown;
  htmlSnapshot?: string | null;
}): Promise<boolean> {
  // Use pre-captured HTML snapshot if available, otherwise try to capture now
  let html = args.htmlSnapshot;

  if (!html) {
    logger.debug('No HTML snapshot provided, attempting to capture now...');
    html = await safeGetPageContent(args.page);
  }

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
      new Promise<never>(
        (_, reject) => setTimeout(() => reject(new Error('LLM healing timeout')), 40000), // Increased to 40 seconds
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
    const actionOptions = {
      ...(args.action.options ?? {}),
      timeout: args.action.options?.timeout ?? 8000,
    };

    if (!locator) {
      continue;
    }
    logger.info(`Attempting LLM healing for ${args.action.type} with suggestion: ${suggestion}`);

    try {
      if (args.action.type === 'click') {
        await locator.first().click(actionOptions);
      } else {
        await locator.first().fill(args.action.value, actionOptions);
      }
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

async function describeFrame(frame: Frame): Promise<string> {
  // Build a breadcrumb-like descriptor so LLM suggestions include iframe context
  const segments: string[] = [];
  let current: Frame | null = frame;

  while (current) {
    if (!current.parentFrame()) {
      segments.unshift('main');
      break;
    }

    try {
      const elementHandle = await current.frameElement();
      const info = await elementHandle.evaluate(el => ({
        id: (el as HTMLElement).id || '',
        name: (el as HTMLIFrameElement).name || '',
        testId: el.getAttribute('data-testid') || '',
        src: (el as HTMLIFrameElement).src || '',
      }));

      let label = 'iframe';
      if (info.id) {
        label = `iframe#${info.id}`;
      } else if (info.testId) {
        label = `iframe[data-testid="${info.testId}"]`;
      } else if (info.name) {
        label = `iframe[name="${info.name}"]`;
      } else if (info.src) {
        label = `iframe[src="${info.src}"]`;
      }

      segments.unshift(label);
    } catch (error) {
      logger.debug('Could not describe frame element:', String(error));
      segments.unshift('iframe');
    }

    current = current.parentFrame();
  }

  const path = segments.join(' > ');
  const url = frame.url();
  return url ? `${path} | url=${url}` : path;
}

function cleanHtmlContent(html: string): string {
  try {
    const document = parse5.parse(html);
    const cleanedParts: string[] = [];

    const tagsToRemove = new Set(['head', 'script', 'style', 'meta', 'link', 'noscript']);

    const traverse = (node: any) => {
      if (node.nodeName && tagsToRemove.has(node.nodeName)) {
        return;
      }

      if (node.nodeName === '#text' && node.value) {
        const trimmed = node.value.trim();
        if (trimmed) {
          cleanedParts.push(trimmed);
        }
        return;
      }

      if (node.nodeName && node.nodeName !== '#document' && node.nodeName !== 'html') {
        const attrs = node.attrs || [];
        const attrString = attrs.map((attr: any) => `${attr.name}="${attr.value}"`).join(' ');

        cleanedParts.push(`<${node.nodeName}${attrString ? ' ' + attrString : ''}>`);
      }

      if (node.childNodes) {
        for (const child of node.childNodes) {
          traverse(child);
        }
      }

      if (
        node.nodeName &&
        node.nodeName !== '#document' &&
        node.nodeName !== 'html' &&
        node.nodeName !== '#text'
      ) {
        cleanedParts.push(`</${node.nodeName}>`);
      }
    };

    traverse(document);

    // Join and normalize whitespace
    return cleanedParts.join(' ').replace(/\s+/g, ' ').trim();
  } catch (error) {
    logger.warn('Failed to clean HTML, using original:', String(error));
    return html;
  }
}

async function safeGetPageContent(page: Page): Promise<string | null> {
  try {
    await page.waitForLoadState('domcontentloaded', { timeout: 2000 }).catch(() => undefined);

    const frames = collectFrames(page);
    const contents: string[] = [];

    for (const frame of frames) {
      try {
        const frameLabel = await describeFrame(frame);
        const content = await frame.content();
        const cleaned = cleanHtmlContent(content);
        contents.push(`---FRAME: ${frameLabel}---\n${cleaned}`);
      } catch (frameError) {
        logger.warn(`Could not capture content for frame ${frame.url()}:`, String(frameError));
        contents.push(
          `---FRAME: ${frame.url()}---\n[Content unavailable - cross-origin or access denied]`,
        );
      }
    }
    logger.debug('Captured page content:', contents.join('\n\n'));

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

  if (!sanitized.startsWith('page.')) {
    logger.debug(`LLM locator suggestion does not start with page.* "${suggestion}"`);
    return null;
  }

  // Avoid executing obviously unsafe code
  if (sanitized.includes(';')) {
    logger.debug(`LLM locator suggestion rejected due to unexpected delimiter "${suggestion}"`);
    return null;
  }

  try {
    const factory = new Function('page', `return (${sanitized});`);
    const result = factory(page);

    if (isLocatorLike(result)) {
      return result;
    }

    // Handle FrameLocator by coercing to a root locator, preserving chain context
    if (isFrameLocatorLike(result)) {
      try {
        const rootLocator = result.locator(':scope');
        if (isLocatorLike(rootLocator)) {
          return rootLocator;
        }
      } catch {
        // ignore and fall through to log below
      }
    }

    logger.debug(`LLM locator suggestion did not resolve to a locator "${suggestion}"`);
    return null;
  } catch (error) {
    logger.warn(`Failed to build locator from LLM suggestion "${suggestion}":`, String(error));
    return null;
  }
}

// Helper function to parse LLM response
function parseResponse(response: string): string[] {
  try {
    logger.debug('Parsing LLM response, length:', response.length);
    logger.debug('First 500 chars of response:', response.substring(0, 500));

    // Remove markdown code block syntax if present
    let cleanedResponse = response.trim();
    const jsonBlockRegex = /```(?:json)?\s*([\s\S]*?)\s*```/;
    const match = cleanedResponse.match(jsonBlockRegex);

    if (match) {
      logger.debug('Found markdown code block, extracting...');
      cleanedResponse = match[1].trim();
    }

    // Remove any ANSI color codes or special characters that CLI might add
    cleanedResponse = cleanedResponse
      .replace(/\u001b\[[\d;]*m/g, '') // Remove ANSI codes
      .replace(/^●\s*/gm, '') // Remove bullet points
      .trim();

    logger.debug('Cleaned response for parsing:', cleanedResponse.substring(0, 500));

    // Try to find JSON object in the response if it's embedded in text
    const jsonMatch = cleanedResponse.match(/\{[\s\S]*"selectors"[\s\S]*\}/);
    if (jsonMatch) {
      logger.debug('Found JSON object in response, extracting...');
      cleanedResponse = jsonMatch[0];
    }

    const parsed = JSON.parse(cleanedResponse);
    logger.debug('Successfully parsed JSON:', parsed);

    if (!parsed.selectors || !Array.isArray(parsed.selectors)) {
      logger.warn('Response missing "selectors" array or it is not an array');
      return [];
    }

    logger.info(`Parsed ${parsed.selectors.length} selector(s) from LLM response`);
    return parsed.selectors;
  } catch (error) {
    logger.error('Failed to parse LLM response:', error);
    logger.error('Raw response (full):', response);
    logger.error('Response type:', typeof response);

    // Last resort: try to extract locator suggestions from text
    logger.warn('Attempting fallback parsing...');
    return attemptFallbackParsing(response);
  }
}

// Fallback parser for when JSON parsing fails
function attemptFallbackParsing(response: string): string[] {
  const selectors: string[] = [];

  // Look for common locator patterns in the text
  const patterns = [
    /page\.getByRole\([^)]+\)/g,
    /page\.getByText\([^)]+\)/g,
    /page\.getByLabel\([^)]+\)/g,
    /page\.getByPlaceholder\([^)]+\)/g,
    /page\.getByTestId\([^)]+\)/g,
    /page\.locator\([^)]+\)/g,
    /page\.frameLocator\([^)]+\)(?:\.frameLocator\([^)]+\))*\.(?:getByRole|getByText|getByLabel|getByPlaceholder|getByTestId|locator)\([^)]+\)/g,
  ];

  for (const pattern of patterns) {
    const matches = response.match(pattern);
    if (matches) {
      selectors.push(...matches);
    }
  }

  if (selectors.length > 0) {
    logger.info(`Fallback parsing found ${selectors.length} selector(s)`);
  } else {
    logger.error('Fallback parsing found no selectors');
  }

  return selectors;
}

// your external integration stub
async function sendToLLMForHealing(payload: {
  selector: string;
  html: string;
  error: string;
}): Promise<{ raw: string; selectors: string[] }> {
  // Check if HTML content is actually available
  const hasValidHtml =
    payload.html &&
    !payload.html.includes('[Content unavailable') &&
    payload.html.trim().length > 100;

  if (!hasValidHtml) {
    logger.warn('HTML content unavailable or insufficient for LLM healing');
    // Return empty selectors to skip healing attempt
    return { raw: 'No HTML content available', selectors: [] };
  }

  const copilot = createCopilot({
    defaultModel: 'claude-sonnet-4.5',
  });

  const systemInstructions = `You are an expert in Playwright test automation with deep knowledge of creating resilient locators. Examine the HTML structure and error details to recommend the most effective alternative locator.

CRITICAL INSTRUCTIONS:
1. Respond with ONLY raw JSON - do NOT wrap your response in markdown code blocks or backticks
2. Do NOT include any explanatory text before or after the JSON
3. The JSON must start with { and end with }
4. Include at least three alternative locator options in a "selectors" array

Example response format (return EXACTLY like this, nothing else):
{
  "selectors": [
    "page.getByRole('button', { name: 'Submit' })",
    "page.locator('button.submit-btn')",
    "page.getByText('Submit')"
  ]
}`;

  const userPrompt = `${systemInstructions}

A Playwright test encountered a failure - the locator was unable to locate the element on the page.
    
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
- If the element is inside an <iframe>, include the full chain of frame locators using page.frameLocator(...), and nest additional frameLocator calls for deeper frames before the final locator.

Respond with ONLY the JSON object containing the "selectors" array. No other text or formatting.`;

  let answer: string;

  try {
    // Try using .ask() method first (VS Code extension)
    const response = await copilot.ask(userPrompt, {
      systemPrompt: systemInstructions,
    });
    answer = response;
    // throw new Error('.ask() method not implemented in this context');
  } catch (error) {
    // Fallback to CLI provider if .ask() is not available
    logger.warn('VS Code extension .ask() not available, falling back to CLI provider');

    const { CopilotCliProvider } = await import('@copilot-bridge/sdk');
    const cliProvider = new CopilotCliProvider({
      model: 'claude-sonnet-4.5',
      timeout: 30000, // Increase timeout to 30 seconds
    });

    logger.info('Sending prompt to CLI provider...');

    try {
      const cliResponse = await cliProvider.sendPrompt(userPrompt, {});

      logger.info('CLI provider response received');
      logger.debug('CLI response structure:', JSON.stringify(cliResponse, null, 2));

      // Extract output from CLI response
      if (cliResponse && typeof cliResponse === 'object' && 'output' in cliResponse) {
        answer = cliResponse.output;
        logger.debug('Extracted answer from CLI response');
      } else {
        logger.error('Unexpected CLI response format:', cliResponse);
        throw new Error('Unexpected CLI response format');
      }
    } catch (cliError) {
      logger.error('CLI provider error:', String(cliError));
      throw cliError;
    }
  }

  const rawResponse = answer;
  logger.debug('LLM raw response:', rawResponse);
  const selectors = parseResponse(rawResponse);

  logger.info('LLM suggested selectors:', selectors);

  return {
    raw: rawResponse,
    selectors: selectors,
  };
}

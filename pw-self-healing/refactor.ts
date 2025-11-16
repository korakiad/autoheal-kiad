import { createCopilot } from '@copilot-bridge/sdk';

// Helper function to parse LLM response
const parseResponse = (response: string): string[] => {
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
};

const sendToLLMForHealing = async (payload: {
  selector: string;
  html: string;
  error: string;
}): Promise<{ raw: string; selectors: string[] }> => {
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
};

// Example usage:
const response = await sendToLLMForHealing({
  selector: 'button.submit-btn',
  html: '<div><button class="submit-btn">Submit</button></div>',
  error: 'Timeout 30000ms exceeded',
});

console.log('Raw LLM response:', response.raw);
console.log('Suggested selectors:', response.selectors);

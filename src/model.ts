/** Talks to a language model with the OpenAI chat format: Workers AI when live, Ollama on a laptop. */

export interface ToolCall {
  id: string;
  function: { name: string; arguments: string };
}

export type Message =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tool_calls: ({ type: "function" } & ToolCall)[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface Tool {
  type: "function";
  function: { name: string; description: string; parameters: object };
}

export interface Reply {
  text: string;
  calls: ToolCall[];
}

export type Model = (messages: Message[], tools: Tool[]) => Promise<Reply>;

export class ModelError extends Error {}

const MAX_TOKENS = 2500; // stops a model that repeats itself

export function modelFrom(env: Env): Model {
  return async (messages, tools) => {
    const body = { messages, tools, max_tokens: MAX_TOKENS, temperature: 0 };
    try {
      const response = env.MODEL_URL
        ? await chat(env.MODEL_URL, { ...body, model: env.MODEL_NAME, reasoning_effort: "none" })
        : await env.AI.run(env.MODEL_NAME as keyof AiModels, { ...body, reasoning_effort: "medium" } as never);
      return readReply(response);
    } catch (error) {
      throw new ModelError(String(error));
    }
  };
}

async function chat(url: string, body: object): Promise<unknown> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`The model answered ${response.status}.`);
  return response.json();
}

function readReply(response: any): Reply {
  const message = response.choices[0].message;
  return { text: message.content ?? "", calls: message.tool_calls ?? [] };
}

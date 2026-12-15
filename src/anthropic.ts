import { buildApiHeaders, type Connection } from "./connection.ts";
import { errorDetail, stripThinking } from "./openai.ts";
import { sseData } from "./sse.ts";
import { TranslationCancelled, type FetchFn, type Prompt, type TranslateResult, type TranslationJob } from "./types.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

/**
 * Lightweight dependency-free Anthropic Messages API streaming client.
 */
export function translateWithAnthropic(
	conn: Connection,
	prompt: Prompt,
	onText: (delta: string) => void,
	fetchFn: FetchFn,
): TranslationJob {
	const controller = new AbortController();

	const result = (async (): Promise<TranslateResult> => {
		const headers = buildApiHeaders(conn, true);

		const payload = {
			model: conn.model,
			max_tokens: conn.maxTokens ?? 4096,
			stream: true,
			system: prompt.system,
			messages: [{ role: "user", content: prompt.user }],
		};

		let text = "";
		let stopReason: string | null = null;

		try {
			const res = await fetchFn(`${conn.endpoint}/v1/messages`, {
				method: "POST",
				headers,
				body: JSON.stringify(payload),
				signal: controller.signal,
			});
			if (!res.ok) {
				const detail = errorDetail(await res.text().catch(() => ""));
				throw new Error(`${conn.endpoint} 返回错误 ${res.status}${detail ? `: ${detail}` : ""}`);
			}

			if (res.body && (res.headers.get("content-type") ?? "").includes("text/event-stream")) {
				for await (const data of sseData(res.body)) {
					if (!data || data === "[DONE]") continue;
					let parsed: unknown;
					try {
						parsed = JSON.parse(data);
					} catch {
						continue;
					}
					if (!isRecord(parsed)) continue;
					if (parsed.type === "error") {
						const errObj = isRecord(parsed.error) ? parsed.error : null;
						const errMsg = typeof errObj?.message === "string" ? errObj.message : "Anthropic API stream error";
						throw new Error(errMsg);
					}
					const delta = isRecord(parsed.delta) ? parsed.delta : null;
					if (parsed.type === "content_block_delta" && delta?.type === "text_delta" && typeof delta.text === "string") {
						text += delta.text;
						onText(delta.text);
					}
					if (parsed.type === "message_delta" && typeof delta?.stop_reason === "string") {
						stopReason = delta.stop_reason;
					}
				}
			} else {
				const parsed: unknown = await res.json();
				if (isRecord(parsed)) {
					stopReason = typeof parsed.stop_reason === "string" ? parsed.stop_reason : null;
					const blocks = Array.isArray(parsed.content) ? parsed.content : [];
					text = blocks
						.flatMap((b: unknown) => (isRecord(b) && b.type === "text" && typeof b.text === "string" ? [b.text] : []))
						.join("");
				}
				if (text) onText(text);
			}
		} catch (err) {
			if (controller.signal.aborted) throw new TranslationCancelled();
			if (err instanceof TypeError) throw new Error(`无法连接 ${conn.endpoint}: ${err.message}`);
			throw err;
		}

		if (stopReason === "refusal") throw new Error("模型拒绝了本次翻译请求。");
		text = stripThinking(text).trim();
		if (!text) throw new Error("模型返回了空译文。");
		return { text, truncated: stopReason === "max_tokens" };
	})();

	return { result, cancel: () => controller.abort() };
}

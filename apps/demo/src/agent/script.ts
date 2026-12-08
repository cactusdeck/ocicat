// The shape of the scripted conversation. Text and arguments may carry
// `{name}` placeholders, filled from what the earlier calls answered.
export type ScriptStep =
	| { kind: "person" | "assistant"; text: string }
	| { kind: "call"; tool: string; args: Record<string, unknown> };

export type Script = readonly ScriptStep[];

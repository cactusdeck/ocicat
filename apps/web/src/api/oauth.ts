import type {
	ConsentDecisionInput,
	ConsentDecisionResult,
	ConsentRequestDTO,
} from "@cactusdeck/pulso-shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "./client";
import { get } from "./queries";

/** The sealed request of one authorization, as `/oauth/authorize` left it in the address. */
export function useConsentRequest(requestId: string | null) {
	return useQuery({
		queryKey: ["oauth", "consent", requestId ?? ""],
		enabled: Boolean(requestId),
		retry: false,
		staleTime: Number.POSITIVE_INFINITY,
		gcTime: 0,
		queryFn: ({ signal }) =>
			get<ConsentRequestDTO>(
				`/oauth2/consent?request_id=${encodeURIComponent(requestId ?? "")}`,
				signal,
			),
	});
}

/** The answer is where to send the browser (the client's own redirect, with `code` or `error`). */
export function useConsentDecision() {
	return useMutation({
		mutationFn: (input: ConsentDecisionInput) =>
			api<ConsentDecisionResult>("POST", "/oauth2/consent/decision", input),
	});
}

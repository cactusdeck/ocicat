import type { LicenseKeyInput, LicenseStatus } from "@cactusdeck/pulso-shared";
import {
	keepPreviousData,
	type QueryClient,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { currentLocale, type Locale, useLocale } from "../i18n";
import { api, upload } from "./client";
import { checked, get, queryKeys } from "./queries";

export const licenseKeys = {
	all: ["admin", "license"] as const,
	/** One per language: the module's `detail` comes in the request's. */
	status: (locale: Locale) => ["admin", "license", locale] as const,
};

const asStatus = (status: LicenseStatus) =>
	checked(status, (s) => s.LicenseStatus);

/** Every change answers the whole page; the module it turns on or off is in `/instance`. */
function settle(qc: QueryClient, status: LicenseStatus) {
	// What another language had cached is from before the change.
	qc.removeQueries({ queryKey: licenseKeys.all, type: "inactive" });
	qc.setQueryData(licenseKeys.status(currentLocale()), status);
	void qc.invalidateQueries({ queryKey: queryKeys.instance });
}

/** Administration → License: the key (never itself: its last 6 at most) and the module. */
export function useLicense() {
	const { locale } = useLocale();
	return useQuery({
		queryKey: licenseKeys.status(locale),
		placeholderData: keepPreviousData,
		queryFn: async ({ signal }) =>
			asStatus(await get<LicenseStatus>("/admin/license", signal)),
	});
}

function useLicenseChange<T>(send: (input: T) => Promise<LicenseStatus>) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async (input: T) => asStatus(await send(input)),
		onSuccess: (status) => settle(qc, status),
	});
}

/** A change without input (removing the key or the module). */
function useLicenseRemoval(path: string) {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: async () => asStatus(await api<LicenseStatus>("DELETE", path)),
		onSuccess: (status) => settle(qc, status),
	});
}

/** Pastes a key; a refusal is 422 with `details.problem`. */
export const useSetLicenseKey = () =>
	useLicenseChange((input: LicenseKeyInput) =>
		api<LicenseStatus>("PUT", "/admin/license/key", input),
	);

export const useRemoveLicenseKey = () =>
	useLicenseRemoval("/admin/license/key");

/** Sends a module file as the body (cut at 10 MB by the server: 413). */
export const useUploadModule = () =>
	useLicenseChange((file: File) =>
		upload<LicenseStatus>("/admin/license/module", file, file.name),
	);

export const useRemoveModule = () => useLicenseRemoval("/admin/license/module");

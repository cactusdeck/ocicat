import type { ProjectDetailDTO } from "@cactusdeck/pulso-shared";
import { useOutletContext } from "react-router";

/** The project of the current route, as `ProjectLayout` loaded it. Only valid below that layout. */
export function useCurrentProject(): ProjectDetailDTO {
	return useOutletContext<ProjectDetailDTO>();
}

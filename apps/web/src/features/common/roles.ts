import type { Role } from "@cactusdeck/pulso-shared";
import type { MessageKey } from "../../i18n";

export const ROLE_KEY: Record<Role, MessageKey> = {
	admin: "role.admin",
	member: "role.member",
	guest: "role.guest",
};

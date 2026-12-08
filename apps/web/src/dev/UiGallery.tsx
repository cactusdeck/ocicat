import type { ColorName, ProjectIcon } from "@cactusdeck/pulso-shared";
import { PRIORITY_ICON_NAMES } from "@cactusdeck/pulso-shared";
import { type ReactNode, useState } from "react";
import { useDensity } from "../app/density";
import { useTheme } from "../app/theme";
import { backdropVars } from "../features/board/backdrop";
import { useLocale } from "../i18n";
import {
	Avatar,
	BrandMark,
	Button,
	ButtonLink,
	ColorPicker,
	Dialog,
	Field,
	IconPicker,
	Input,
	Menu,
	MultiPicker,
	Popover,
	PriorityIcon,
	Select,
	Spinner,
	Textarea,
	useMenuDialog,
	useToast,
} from "../ui";
import { PRIORITY_ICON_COMPONENTS } from "../ui/icons";
import styles from "./UiGallery.module.css";

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className={styles.section}>
			<h2 className={styles.h2}>{title}</h2>
			<div className={styles.surface}>{children}</div>
		</section>
	);
}

const ROLES = [
	{ value: "admin", label: "Admin" },
	{ value: "member", label: "Member" },
	{ value: "guest", label: "Guest", disabled: true },
];

/** Dev-only gallery at /dev/ui: every primitive in every variant and state. */
export default function UiGallery() {
	const { pref, resolved, setPref } = useTheme();
	const { density, setDensity } = useDensity();
	const { locale, setLocale } = useLocale();
	const toast = useToast();
	const [open, setOpen] = useState(false);
	const remove = useMenuDialog();
	const [role, setRole] = useState("member");
	const [empty, setEmpty] = useState("");
	const [color, setColor] = useState<ColorName>("green");
	const [icon, setIcon] = useState<ProjectIcon>("rocket");
	const [people, setPeople] = useState<string[]>(["bea"]);

	return (
		<main className={styles.page}>
			<header className={styles.top}>
				<div>
					<h1 className={styles.h1}>UI primitives</h1>
					<p className={styles.muted}>
						Theme: {pref} (resolved {resolved}) · Locale: {locale} · Density:{" "}
						{density}
					</p>
				</div>
				<div className={styles.row}>
					{(["system", "light", "dark"] as const).map((p) => (
						<Button
							key={p}
							size="sm"
							variant={pref === p ? "primary" : "secondary"}
							onClick={() => setPref(p)}
						>
							{p}
						</Button>
					))}
					{(["comfortable", "compact"] as const).map((d) => (
						<Button
							key={d}
							size="sm"
							variant={density === d ? "primary" : "secondary"}
							onClick={() => setDensity(d)}
						>
							{d}
						</Button>
					))}
					<Button
						size="sm"
						onClick={() => {
							setLocale(locale === "es" ? "en" : "es").catch(() => {});
						}}
					>
						{locale === "es" ? "EN" : "ES"}
					</Button>
				</div>
			</header>

			<Section title="Button">
				{(["primary", "secondary", "ghost", "danger"] as const).map((v) => (
					<div className={styles.row} key={v}>
						<Button variant={v}>{v}</Button>
						<Button variant={v} size="sm">
							{v} sm
						</Button>
						<Button variant={v} loading>
							loading
						</Button>
						<Button variant={v} disabled>
							disabled
						</Button>
					</div>
				))}
				<div className={styles.row}>
					<ButtonLink href="#gallery-link">link</ButtonLink>
					<ButtonLink href="#gallery-link" variant="primary" size="sm">
						link sm
					</ButtonLink>
				</div>
			</Section>

			<Section title="Input and Field">
				<div className={styles.grid}>
					<Field label="Email" hint="We never share it.">
						<Input placeholder="you@company.com" />
					</Field>
					<Field label="Name" required>
						<Input defaultValue="Ana Lopez" />
					</Field>
					<Field label="Password" error="Use at least 10 characters.">
						<Input type="password" defaultValue="short" />
					</Field>
					<Field label="Disabled">
						<Input disabled defaultValue="Read only value" />
					</Field>
				</div>
			</Section>

			<Section title="Textarea">
				<div className={styles.grid}>
					<Field label="Description" hint="Up to 500 characters.">
						<Textarea placeholder="What is this project for?" />
					</Field>
					<Field label="With error" error="Too long.">
						<Textarea defaultValue="Some text" />
					</Field>
					<Field label="Disabled">
						<Textarea disabled defaultValue="Read only value" />
					</Field>
				</div>
			</Section>

			<Section title="ColorPicker">
				<ColorPicker value={color} onChange={setColor} aria-label="Color" />
			</Section>

			<Section title="IconPicker">
				<IconPicker
					value={icon}
					color={color}
					onChange={setIcon}
					aria-label="Icon"
				/>
			</Section>

			<Section title="Select">
				<div className={styles.grid}>
					<Field label="Role" hint="Controls what the person can do.">
						<Select options={ROLES} value={role} onValueChange={setRole} />
					</Field>
					<Field label="Empty (placeholder)">
						<Select options={ROLES} value={empty} onValueChange={setEmpty} />
					</Field>
					<Field label="With error" error="Pick a role.">
						<Select options={ROLES} value="" onValueChange={() => {}} />
					</Field>
					<Field label="Disabled">
						<Select
							options={ROLES}
							value="admin"
							onValueChange={() => {}}
							disabled
						/>
					</Field>
				</div>
			</Section>

			<Section title="Menu">
				<div className={styles.row}>
					<Menu
						trigger={<Button>Actions</Button>}
						items={[
							{
								id: "rename",
								label: "Rename",
								onSelect: () => toast.show({ title: "Rename" }),
							},
							{
								id: "duplicate",
								label: "Duplicate",
								onSelect: () => toast.show({ title: "Duplicate" }),
							},
							{
								id: "download",
								label: "Download (a link)",
								href: "#gallery-download",
							},
							{
								id: "archived",
								label: "Archived (disabled)",
								onSelect: () => {},
								disabled: true,
							},
							{ separator: true },
							{
								id: "delete",
								label: "Delete",
								tone: "danger",
								onSelect: remove.openFrom,
							},
						]}
					/>
				</div>
				<Dialog
					{...remove.dialogProps}
					title="Delete this item?"
					description="Closing this dialog returns focus to the Actions button."
				/>
			</Section>

			<Section title="Dialog">
				<div className={styles.row}>
					<Button onClick={() => setOpen(true)}>Open dialog</Button>
				</div>
				<Dialog
					open={open}
					onOpenChange={setOpen}
					title="Invite a teammate"
					description="They get an email with a link to join this workspace."
					footer={
						<>
							<Button variant="ghost" onClick={() => setOpen(false)}>
								Cancel
							</Button>
							<Button variant="primary" onClick={() => setOpen(false)}>
								Send invite
							</Button>
						</>
					}
				>
					<Field label="Email">
						<Input placeholder="name@company.com" />
					</Field>
				</Dialog>
			</Section>

			<Section title="Toast">
				<div className={styles.row}>
					<Button
						onClick={() =>
							toast.show({
								title: "Saved",
								description: "Your changes are live.",
								tone: "success",
							})
						}
					>
						Success
					</Button>
					<Button
						onClick={() =>
							toast.show({
								title: "Could not save",
								description: "Try again in a moment.",
								tone: "error",
							})
						}
					>
						Error
					</Button>
					<Button
						onClick={() => toast.show({ title: "Heads up", tone: "info" })}
					>
						Info
					</Button>
				</div>
			</Section>

			<Section title="Avatar">
				<div className={styles.row}>
					{[
						"Ana Lopez",
						"Bruno Diaz",
						"Carla",
						"Diego Ramos",
						"Elena Ruiz",
						"Fabio",
					].map((n) => (
						<Avatar key={n} name={n} />
					))}
					<Avatar name="Ana Lopez" size="sm" />
					<Avatar name="Ana Lopez" size="lg" />
					<Avatar name="Broken image" src="/missing.png" size="lg" />
				</div>
			</Section>

			<Section title="Popover and MultiPicker">
				<div className={styles.row}>
					<Popover
						aria-label="Popover example"
						trigger={<Button>Open popover</Button>}
					>
						<p className={styles.muted} style={{ margin: 12 }}>
							Any content; Esc or an outside click closes it.
						</p>
					</Popover>
					<div style={{ width: 260 }}>
						<MultiPicker
							label="Assignees"
							filterPlaceholder="Search people"
							emptyText="Nobody matches"
							items={[
								{
									id: "ana",
									label: "Ana Lopez",
									leading: <Avatar name="Ana Lopez" size="sm" decorative />,
								},
								{
									id: "bea",
									label: "Bea Ruiz",
									leading: <Avatar name="Bea Ruiz" size="sm" decorative />,
								},
								{
									id: "cris",
									label: "Cris Diaz",
									hint: "cris@example.com",
									leading: <Avatar name="Cris Diaz" size="sm" decorative />,
								},
							]}
							selected={people}
							onToggle={(id, on) =>
								setPeople((list) =>
									on ? [...list, id] : list.filter((x) => x !== id),
								)
							}
						/>
					</div>
				</div>
			</Section>

			<Section title="Priority icons">
				<div className={styles.row}>
					{PRIORITY_ICON_NAMES.map((name) => {
						const Glyph = PRIORITY_ICON_COMPONENTS[name];
						return (
							<span key={name} className={styles.row}>
								<Glyph size={18} /> {name}
							</span>
						);
					})}
				</div>
			</Section>

			<Section title="Priorities (as the installation draws them)">
				<div className={styles.row}>
					{(["urgent", "high", "medium", "low", "none"] as const).map((p) => (
						<span key={p} className={styles.row}>
							<PriorityIcon priority={p} size={18} /> {p}
						</span>
					))}
				</div>
			</Section>

			<Section title="Brand mark">
				<div className={styles.row}>
					<BrandMark size={20} />
					<BrandMark size={28} />
				</div>
			</Section>

			<Section title="Spinner">
				<div className={styles.row}>
					<Spinner size={14} />
					<Spinner size={20} />
					<Spinner size={28} />
				</div>
			</Section>

			<Section title="Board background (the scrim keeps text at 4.5:1)">
				<div className={styles.swatches}>
					{(
						[
							["darkest picture", "black"],
							["lightest picture", "white"],
							["blue", "var(--color-blue)"],
							["amber", "var(--color-amber)"],
						] as const
					).map(([name, bg]) => (
						<div
							key={name}
							className={`${styles.swatch} ${styles.backdrop}`}
							style={{ "--board-bg": bg } as React.CSSProperties}
						>
							<strong>{name}</strong>
							<span>Primary text on the scrim</span>
							<span className={styles.muted}>Secondary text on the scrim</span>
						</div>
					))}
					<div
						className={`${styles.swatch} ${styles.backdrop}`}
						style={backdropVars({ kind: "color", color: "violet" })}
					>
						<strong>backdropVars(violet)</strong>
						<span className={styles.column}>A column keeps its surface</span>
					</div>
				</div>
			</Section>

			<Section title="Text, borders and surfaces">
				<div className={styles.swatches}>
					{["bg", "surface", "surface-2"].map((s) => (
						<div
							key={s}
							className={styles.swatch}
							style={{ background: `var(--${s})` }}
						>
							<strong>{s}</strong>
							<span>Primary text on {s}</span>
							<span className={styles.muted}>Secondary text on {s}</span>
							<span className={styles.accent}>Accent text on {s}</span>
							<span className={styles.danger}>Danger text on {s}</span>
						</div>
					))}
				</div>
			</Section>
		</main>
	);
}

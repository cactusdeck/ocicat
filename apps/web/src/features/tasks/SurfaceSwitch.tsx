import { useUpdateProfile } from "../../api/queries";
import { type TaskView, useTaskView } from "../../app/taskView";
import { useT } from "../../i18n";
import { Segmented, useToast } from "../../ui";
import { PanelRightIcon, WindowCenterIcon } from "./sheetIcons";

/**
 * Side panel or centered window, from the sheet itself: the sheet changes at once and the profile
 * keeps the choice; if the save fails, the sheet goes back and says so.
 */
export function SurfaceSwitch() {
	const t = useT();
	const toast = useToast();
	const { taskView, setTaskView } = useTaskView();
	const update = useUpdateProfile();
	return (
		<Segmented
			label={t("task.surface")}
			iconOnly
			value={taskView}
			onChange={(value) => {
				const before = taskView;
				const next = value as TaskView;
				if (next === before) return;
				setTaskView(next);
				update.mutateAsync({ taskView: next }).catch(() => {
					setTaskView(before);
					toast.show({ title: t("errors.generic"), tone: "error" });
				});
			}}
			options={[
				{
					value: "drawer",
					label: t("taskView.drawer"),
					icon: <PanelRightIcon />,
				},
				{
					value: "modal",
					label: t("taskView.modal"),
					icon: <WindowCenterIcon />,
				},
			]}
		/>
	);
}

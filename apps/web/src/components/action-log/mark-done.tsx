import { IconCircleCheck } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ActionItem, actionItemKey } from "@workspace/service/local/action-log/keys";
import { Button } from "@workspace/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@workspace/ui/components/dialog";
import { Input } from "@workspace/ui/components/input";
import { Label } from "@workspace/ui/components/label";
import { Textarea } from "@workspace/ui/components/textarea";
import { useState } from "react";
import { WriteErrorMessage } from "@/components/write-error-message";
import { useBrandParams } from "@/hooks/use-route-params";
import { useWriteErrorMessage } from "@/lib/write-errors";
import { getDoneItemsFn, markActionDoneFn } from "@/server/actions";

export const DEFAULT_RECHECK_DAYS = 14;

export const actionKeys = {
	done: (brandId: string) => ["action-done-items", brandId] as const,
	log: (brandId: string) => ["action-log", brandId] as const,
};

/** A YYYY-MM-DD day shown in the viewer's locale, read as a local date so it doesn't shift a day. */
export const formatDay = (day: string) => new Date(`${day}T00:00:00`).toLocaleDateString();

const localToday = () => new Date().toLocaleDateString("en-CA");

export function useDoneItems(brandId: string) {
	return useQuery({
		queryKey: actionKeys.done(brandId),
		queryFn: () => getDoneItemsFn({ data: { brandId } }),
		staleTime: 60_000,
	});
}

function MarkDoneDialog({
	brandId,
	item,
	promptIds,
	label,
}: {
	brandId: string;
	item: ActionItem;
	promptIds: string[];
	label: string;
}) {
	const queryClient = useQueryClient();
	const writeError = useWriteErrorMessage();
	const [open, setOpen] = useState(false);
	const [doneOn, setDoneOn] = useState(localToday);
	const [note, setNote] = useState("");
	const [days, setDays] = useState(String(DEFAULT_RECHECK_DAYS));
	const save = useMutation({
		mutationFn: () =>
			markActionDoneFn({
				data: { brandId, item, promptIds, note: note.trim() || null, doneOn, recheckAfterDays: Number(days) },
			}),
		onSuccess: async () => {
			setOpen(false);
			setNote("");
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: actionKeys.done(brandId) }),
				queryClient.invalidateQueries({ queryKey: actionKeys.log(brandId) }),
			]);
		},
	});
	const validDays = /^\d+$/.test(days) && Number(days) >= 1 && Number(days) <= 90;

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (next) save.reset();
			}}
		>
			<DialogTrigger render={<Button variant="outline" size="sm" className="cursor-pointer" />}>
				Mark Done
			</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Mark Done</DialogTitle>
					<DialogDescription>
						{label}. Its {promptIds.length === 1 ? "prompt runs" : `${promptIds.length} prompts run`} again on the same
						routes and points after the re-check delay, and the Actions page compares the answers before and after.
					</DialogDescription>
				</DialogHeader>
				<div className="grid gap-4 sm:grid-cols-2">
					<div className="space-y-2">
						<Label htmlFor="action-done-on">Date Done</Label>
						<Input id="action-done-on" type="date" value={doneOn} onChange={(e) => setDoneOn(e.target.value)} />
					</div>
					<div className="space-y-2">
						<Label htmlFor="action-recheck-days">Re-Check After (Days)</Label>
						<Input
							id="action-recheck-days"
							type="number"
							min={1}
							max={90}
							value={days}
							onChange={(e) => setDays(e.target.value)}
						/>
					</div>
				</div>
				<div className="space-y-2">
					<Label htmlFor="action-note">Note</Label>
					<Textarea
						id="action-note"
						value={note}
						maxLength={2000}
						placeholder="What was done, and where"
						onChange={(e) => setNote(e.target.value)}
					/>
				</div>
				{save.error && (
					<div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
						<WriteErrorMessage message={writeError(save.error, "Couldn't mark it done. Please try again.")} />
					</div>
				)}
				<DialogFooter>
					<Button variant="outline" onClick={() => setOpen(false)} className="cursor-pointer">
						Cancel
					</Button>
					<Button
						onClick={() => save.mutate()}
						disabled={save.isPending || !doneOn || !validDays}
						className="cursor-pointer"
					>
						{save.isPending ? "Saving..." : "Mark Done"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/**
 * Marks an opportunity, gap or wrong fact done, or shows when it was, linking to the Actions page.
 * Hidden when the item has no tracked prompts, since there'd be nothing to re-check.
 */
export function MarkDone({
	brandId,
	item,
	promptIds,
	label,
}: {
	brandId: string;
	item: ActionItem;
	promptIds: string[];
	/** What's being marked done, in a few words, for the dialog. */
	label: string;
}) {
	const brandParams = useBrandParams();
	const { data: done } = useDoneItems(brandId);
	const existing = done?.[actionItemKey(item)];
	if (existing)
		return (
			<Link
				to="/app/org/$org/brand/$brand/actions"
				params={brandParams}
				hash={existing.actionId}
				className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-700 hover:underline"
			>
				<IconCircleCheck className="size-3.5" />
				Done {formatDay(existing.doneOn)}
			</Link>
		);
	if (promptIds.length === 0) return null;
	return <MarkDoneDialog brandId={brandId} item={item} promptIds={promptIds} label={label} />;
}

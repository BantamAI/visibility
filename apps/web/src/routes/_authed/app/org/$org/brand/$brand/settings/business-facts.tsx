import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Button } from "@workspace/ui/components/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@workspace/ui/components/card";
import { Checkbox } from "@workspace/ui/components/checkbox";
import { Input } from "@workspace/ui/components/input";
import { Label } from "@workspace/ui/components/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@workspace/ui/components/select";
import { Textarea } from "@workspace/ui/components/textarea";
import { type ReactNode, useState } from "react";
import { useBrandId } from "@/hooks/use-brand-id";
import { useBrandParams } from "@/hooks/use-route-params";
import { pageHead } from "@/lib/route-head";
import { useWriteErrorMessage } from "@/lib/write-errors";
import { getBusinessFactsFn, saveBusinessFactsFn } from "@/server/fact-accuracy";

export const Route = createFileRoute("/_authed/app/org/$org/brand/$brand/settings/business-facts")({
	staticData: { crumb: "Business Facts" },
	head: pageHead({ description: "The facts AI answers about this business are checked against." }),
	component: BusinessFactsPage,
});

type Loaded = Awaited<ReturnType<typeof getBusinessFactsFn>>;
type Facts = Loaded["facts"];
type Status = NonNullable<Facts["status"]>;

const DAYS = [
	["mon", "Monday"],
	["tue", "Tuesday"],
	["wed", "Wednesday"],
	["thu", "Thursday"],
	["fri", "Friday"],
	["sat", "Saturday"],
	["sun", "Sunday"],
] as const;
type Day = (typeof DAYS)[number][0];

interface DayForm {
	closed: boolean;
	opens: string;
	closes: string;
}

type Tri = "unknown" | "yes" | "no";
const triOf = (value: boolean | null): Tri => (value === null ? "unknown" : value ? "yes" : "no");
const boolOf = (value: Tri) => (value === "unknown" ? null : value === "yes");

const lines = (text: string) =>
	text
		.split(/[\n,]/)
		.map((line) => line.trim())
		.filter(Boolean);

let priceRows = 0;
const priceRowId = () => `price-${++priceRows}`;

interface PriceForm {
	id: string;
	service: string;
	low: string;
	high: string;
}

function hoursForm(hours: Facts["hours"]): Record<Day, DayForm> | null {
	if (!hours) return null;
	return Object.fromEntries(
		DAYS.map(([day]) => {
			const intervals = hours[day];
			return [
				day,
				intervals.length === 0
					? { closed: true, opens: "08:00", closes: "17:00" }
					: { closed: false, opens: intervals[0].opens, closes: intervals[intervals.length - 1].closes },
			];
		}),
	) as Record<Day, DayForm>;
}

const DEFAULT_HOURS = Object.fromEntries(
	DAYS.map(([day]) => [day, { closed: day === "sun", opens: "08:00", closes: "17:00" }]),
) as Record<Day, DayForm>;

function TriSelect({ id, value, onChange }: { id: string; value: Tri; onChange: (value: Tri) => void }) {
	return (
		<Select
			items={{ unknown: "Not Entered", yes: "Yes", no: "No" }}
			value={value}
			onValueChange={(next) => onChange(next as Tri)}
		>
			<SelectTrigger id={id} className="w-40">
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value="unknown">Not Entered</SelectItem>
				<SelectItem value="yes">Yes</SelectItem>
				<SelectItem value="no">No</SelectItem>
			</SelectContent>
		</Select>
	);
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
	return (
		<div className="space-y-1.5">
			<Label htmlFor={id}>{label}</Label>
			{children}
			{hint && <p className="text-muted-foreground text-xs">{hint}</p>}
		</div>
	);
}

function FactsForm({ loaded, onSaved }: { loaded: Loaded; onSaved: () => Promise<void> }) {
	const brandId = useBrandId();
	const brandParams = useBrandParams();
	const writeError = useWriteErrorMessage();
	const { facts } = loaded;
	const [hours, setHours] = useState(hoursForm(facts.hours));
	const [emergency, setEmergency] = useState(triOf(facts.emergency24h));
	const [licensed, setLicensed] = useState(triOf(facts.licensed));
	const [licenseNumbers, setLicenseNumbers] = useState(facts.licenseNumbers.join(", "));
	const [insured, setInsured] = useState(triOf(facts.insured));
	const [status, setStatus] = useState<Status | "unknown">(facts.status ?? "unknown");
	const [otherPhones, setOtherPhones] = useState(facts.otherPhones.join("\n"));
	const [otherServices, setOtherServices] = useState(facts.otherServices.join("\n"));
	const [notOffered, setNotOffered] = useState(facts.servicesNotOffered.join("\n"));
	const [prices, setPrices] = useState<PriceForm[]>(
		facts.prices.map(({ service, low, high }) => ({
			id: priceRowId(),
			service,
			low: String(low),
			high: high === null ? "" : String(high),
		})),
	);
	const [saving, setSaving] = useState(false);
	const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

	const setPrice = (id: string, change: Partial<PriceForm>) =>
		setPrices((current) => current.map((price) => (price.id === id ? { ...price, ...change } : price)));

	const setDay = (day: Day, change: Partial<DayForm>) =>
		setHours((current) => current && { ...current, [day]: { ...current[day], ...change } });

	const save = async () => {
		setSaving(true);
		setMessage(null);
		try {
			const priced = prices.filter((price) => price.service.trim());
			if (priced.some((price) => !Number.isFinite(Number(price.low)) || price.low.trim() === ""))
				throw new Error("Give every price a starting amount in dollars");
			await saveBusinessFactsFn({
				data: {
					brandId,
					hours: hours
						? (Object.fromEntries(
								DAYS.map(([day]) => [
									day,
									hours[day].closed ? [] : [{ opens: hours[day].opens, closes: hours[day].closes }],
								]),
							) as Record<Day, { opens: string; closes: string }[]>)
						: null,
					emergency24h: boolOf(emergency),
					otherPhones: lines(otherPhones),
					licensed: boolOf(licensed),
					licenseNumbers: lines(licenseNumbers),
					insured: boolOf(insured),
					status: status === "unknown" ? null : status,
					otherServices: lines(otherServices),
					servicesNotOffered: lines(notOffered),
					prices: priced.map((price) => ({
						service: price.service,
						low: Number(price.low),
						high: price.high.trim() === "" ? null : Number(price.high),
					})),
				},
			});
			await onSaved();
			setMessage({ error: false, text: "Saved. Every answer already checked is checked again against these facts." });
		} catch (error) {
			setMessage({ error: true, text: writeError(error, "Couldn't save the facts.") });
		} finally {
			setSaving(false);
		}
	};

	return (
		<div className="space-y-6">
			<Card>
				<CardHeader>
					<CardTitle>Contact, Areas and Services</CardTitle>
					<CardDescription>Entered on their own pages, and checked here too.</CardDescription>
				</CardHeader>
				<CardContent className="grid gap-4 text-sm md:grid-cols-3">
					<div>
						<p className="font-medium">Phone</p>
						<p className="text-muted-foreground">{loaded.phone ?? "Not entered"}</p>
						<Link to="/app/org/$org/brand/$brand/settings/place-ids" params={brandParams} className="text-xs underline">
							Edit on Place IDs
						</Link>
					</div>
					<div>
						<p className="font-medium">Service Areas</p>
						<p className="text-muted-foreground">{loaded.areas.join(", ") || "None"}</p>
						<Link
							to="/app/org/$org/brand/$brand/settings/service-areas"
							params={brandParams}
							className="text-xs underline"
						>
							Edit on Service Areas
						</Link>
					</div>
					<div>
						<p className="font-medium">Services</p>
						<p className="text-muted-foreground">{loaded.services.join(", ") || "None"}</p>
						<Link
							to="/app/org/$org/brand/$brand/settings/local-competitors"
							params={brandParams}
							className="text-xs underline"
						>
							Edit on Local Competitors
						</Link>
					</div>
				</CardContent>
			</Card>

			<Card>
				<CardHeader>
					<CardTitle>Hours</CardTitle>
					<CardDescription>Regular opening hours, in the business&apos;s local time.</CardDescription>
				</CardHeader>
				<CardContent className="space-y-4">
					{hours ? (
						<>
							<div className="space-y-2">
								{DAYS.map(([day, name]) => (
									<div key={day} className="flex flex-wrap items-center gap-3">
										<span className="w-24 text-sm">{name}</span>
										<div className="flex items-center gap-2">
											<Checkbox
												id={`closed-${day}`}
												checked={hours[day].closed}
												onCheckedChange={(checked) => setDay(day, { closed: checked === true })}
											/>
											<Label htmlFor={`closed-${day}`} className="font-normal">
												Closed
											</Label>
										</div>
										{!hours[day].closed && (
											<>
												<Input
													type="time"
													aria-label={`${name} opens`}
													className="w-32"
													value={hours[day].opens}
													onChange={(event) => setDay(day, { opens: event.target.value })}
												/>
												<span className="text-muted-foreground text-sm">to</span>
												<Input
													type="time"
													aria-label={`${name} closes`}
													className="w-32"
													value={hours[day].closes}
													onChange={(event) => setDay(day, { closes: event.target.value })}
												/>
											</>
										)}
									</div>
								))}
							</div>
							<Button variant="outline" size="sm" onClick={() => setHours(null)}>
								Clear Hours
							</Button>
						</>
					) : (
						<Button variant="outline" size="sm" onClick={() => setHours(DEFAULT_HOURS)}>
							Enter Hours
						</Button>
					)}
					<Field
						id="emergency"
						label="Answers Calls 24 Hours"
						hint="Yes if it takes emergency calls around the clock, so answers saying it's open 24/7 aren't flagged."
					>
						<TriSelect id="emergency" value={emergency} onChange={setEmergency} />
					</Field>
				</CardContent>
			</Card>

			<Card>
				<CardHeader>
					<CardTitle>Licensing and Status</CardTitle>
				</CardHeader>
				<CardContent className="grid gap-4 md:grid-cols-2">
					<Field id="licensed" label="Licensed">
						<TriSelect id="licensed" value={licensed} onChange={setLicensed} />
					</Field>
					<Field id="license-numbers" label="License Numbers" hint="Separate several with commas.">
						<Input
							id="license-numbers"
							value={licenseNumbers}
							onChange={(event) => setLicenseNumbers(event.target.value)}
						/>
					</Field>
					<Field id="insured" label="Insured">
						<TriSelect id="insured" value={insured} onChange={setInsured} />
					</Field>
					<Field id="status" label="Status">
						<Select
							items={{
								unknown: "Not Entered",
								operating: "Operating",
								temporarily_closed: "Temporarily Closed",
								permanently_closed: "Permanently Closed",
							}}
							value={status}
							onValueChange={(next) => setStatus(next as Status | "unknown")}
						>
							<SelectTrigger id="status" className="w-52">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="unknown">Not Entered</SelectItem>
								<SelectItem value="operating">Operating</SelectItem>
								<SelectItem value="temporarily_closed">Temporarily Closed</SelectItem>
								<SelectItem value="permanently_closed">Permanently Closed</SelectItem>
							</SelectContent>
						</Select>
					</Field>
				</CardContent>
			</Card>

			<Card>
				<CardHeader>
					<CardTitle>Phones and Services</CardTitle>
					<CardDescription>One per line.</CardDescription>
				</CardHeader>
				<CardContent className="grid gap-4 md:grid-cols-3">
					<Field id="other-phones" label="Other Phones" hint="Tracking and other lines the business publishes.">
						<Textarea
							id="other-phones"
							rows={4}
							value={otherPhones}
							onChange={(event) => setOtherPhones(event.target.value)}
						/>
					</Field>
					<Field id="other-services" label="Other Services" hint="Beyond the services and jobs above.">
						<Textarea
							id="other-services"
							rows={4}
							value={otherServices}
							onChange={(event) => setOtherServices(event.target.value)}
						/>
					</Field>
					<Field id="not-offered" label="Services Not Offered" hint="Answers saying it offers these are flagged.">
						<Textarea
							id="not-offered"
							rows={4}
							value={notOffered}
							onChange={(event) => setNotOffered(event.target.value)}
						/>
					</Field>
				</CardContent>
			</Card>

			<Card>
				<CardHeader>
					<CardTitle>Prices</CardTitle>
					<CardDescription>
						What it charges, in dollars. Leave the high end empty for a single or starting price.
					</CardDescription>
				</CardHeader>
				<CardContent className="space-y-2">
					{prices.map((price) => (
						<div key={price.id} className="flex flex-wrap items-center gap-2">
							<Input
								aria-label="Service"
								placeholder="Drain cleaning"
								className="w-64"
								value={price.service}
								onChange={(event) => setPrice(price.id, { service: event.target.value })}
							/>
							<Input
								aria-label="Low"
								inputMode="decimal"
								placeholder="150"
								className="w-28"
								value={price.low}
								onChange={(event) => setPrice(price.id, { low: event.target.value })}
							/>
							<span className="text-muted-foreground text-sm">to</span>
							<Input
								aria-label="High"
								inputMode="decimal"
								placeholder="300"
								className="w-28"
								value={price.high}
								onChange={(event) => setPrice(price.id, { high: event.target.value })}
							/>
							<Button variant="ghost" size="sm" onClick={() => setPrices(prices.filter(({ id }) => id !== price.id))}>
								Remove
							</Button>
						</div>
					))}
					<Button
						variant="outline"
						size="sm"
						onClick={() => setPrices([...prices, { id: priceRowId(), service: "", low: "", high: "" }])}
					>
						Add Price
					</Button>
				</CardContent>
			</Card>

			<div className="flex items-center gap-4">
				<Button onClick={save} disabled={saving}>
					{saving ? "Saving..." : "Save Facts"}
				</Button>
				{message && (
					<p className={message.error ? "text-destructive text-sm" : "text-muted-foreground text-sm"}>{message.text}</p>
				)}
			</div>
		</div>
	);
}

function BusinessFactsPage() {
	const brandId = useBrandId();
	const queryClient = useQueryClient();
	const queryKey = ["business-facts", brandId];
	const { data, isLoading } = useQuery({
		queryKey,
		queryFn: () => getBusinessFactsFn({ data: { brandId } }),
		enabled: !!brandId,
	});

	return (
		<div className="max-w-5xl space-y-6">
			<div>
				<h1 className="text-3xl font-bold">Business Facts</h1>
				<p className="text-muted-foreground">
					What the business publishes about itself. Claims in answers to branded prompts are checked against these facts
					on the Fact Accuracy page. A fact left blank isn&apos;t checked, so a claim about it shows as unverified
					rather than wrong.
				</p>
			</div>
			{isLoading || !data ? (
				<p className="text-muted-foreground">Loading...</p>
			) : (
				<FactsForm
					key={data.facts.updatedAt ?? "new"}
					loaded={data}
					onSaved={() => queryClient.invalidateQueries({ queryKey })}
				/>
			)}
		</div>
	);
}

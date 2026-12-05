export interface DashboardSection {
  path: string;
  label: string;
  number: string;
  ready: boolean;
}

export const dashboardSections: DashboardSection[] = [
  { path: "/briefing", label: "Briefing", number: "01", ready: true },
  { path: "/positions", label: "Positions", number: "02", ready: true },
  { path: "/first-contact", label: "First contact", number: "03", ready: true },
  { path: "/economy", label: "Economy", number: "04", ready: true },
  { path: "/rounds", label: "Rounds", number: "05", ready: true },
  { path: "/setup", label: "Defensive setup", number: "06", ready: false },
  { path: "/igl-sheet", label: "IGL sheet", number: "06", ready: true },
  { path: "/overlay", label: "Replay overlay", number: "07", ready: false },
  { path: "/validation", label: "Validation", number: "08", ready: false },
];
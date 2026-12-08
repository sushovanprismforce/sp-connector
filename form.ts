// Shared form values and option lists for the registration form. The UI is A2UI; see a2ui.ts.

export type Step = 1 | 2 | 3;

export const TICKETS = [
  { label: "Standard", value: "standard" },
  { label: "VIP", value: "vip" },
  { label: "Student", value: "student" },
] as const;

export const DIETARY = [
  { label: "Vegetarian", value: "vegetarian" },
  { label: "Vegan", value: "vegan" },
  { label: "Gluten free", value: "gluten_free" },
] as const;

export interface FormValues {
  name: string;
  email: string;
  location: string;
  ticket: string[];
  date: string;
  dietary: string[];
  newsletter: boolean;
  confirmed: boolean;
}

export const emptyForm = (): FormValues => ({
  name: "",
  email: "",
  location: "",
  ticket: ["standard"],
  date: "",
  dietary: [],
  newsletter: false,
  confirmed: false,
});

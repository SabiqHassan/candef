/** Province and territory codes with their names (the data holds codes; people type names). */
export const PROVINCES = [
  ["ON", "Ontario"],
  ["QC", "Quebec"],
  ["BC", "British Columbia"],
  ["AB", "Alberta"],
  ["NS", "Nova Scotia"],
  ["NB", "New Brunswick"],
  ["NL", "Newfoundland and Labrador"],
  ["MB", "Manitoba"],
  ["SK", "Saskatchewan"],
  ["PE", "Prince Edward Island"],
  ["YT", "Yukon"],
  ["NT", "Northwest Territories"],
  ["NU", "Nunavut"],
] as const;

const NAMES = new Map<string, string>(PROVINCES);

/** The full name of a province code; an unknown code is returned as it is. */
export const provinceName = (code: string): string => NAMES.get(code) ?? code;

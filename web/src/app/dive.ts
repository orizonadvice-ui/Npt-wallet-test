// The dive: Home's card sinks into view once after an unlock, not at each visit.
let due = false;
export const diveNext = (): void => {
  due = true;
};
export function takeDive(): boolean {
  const now = due;
  due = false;
  return now;
}

// Stands in for Conductor's artifact API so the sample views run as plain pages.
export const artifact = {
  data: async () => ({ data: await (await fetch(new URL("./sample-data.json", import.meta.url))).json() }),
};

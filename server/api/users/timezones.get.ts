import { Timezone } from "../../../db/models";

export default defineEventHandler(async (event) => {
  await userCheck(event, undefined, undefined, undefined);

  const timezones = await Timezone.findAll();

  return timezones;
});

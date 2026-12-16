export default defineEventHandler(async (event) => {
  await userCheck(event, undefined, undefined, undefined);

  return await listRmfVersions();
});

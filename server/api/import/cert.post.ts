import * as fs from "fs";
import * as path from "path";
import { IncomingMessage } from "http";
import * as tar from "tar";
import formidable from "formidable";
import { withTempDir } from "../../utils/tempFiles";

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig();
  const checkResult = await requireSessionUser(event, undefined, undefined, undefined);
  if (checkResult.UserRoleId === 1) {
    console.log("Starting Upload");

    const certLocation = "/cert_loc";
    await fs.promises.mkdir(config.temp_folder, { recursive: true }).catch(stagingError);
    const archiveName = await withTempDir("cert-import", async (dir) => {
      const body = await proccessNodeRequest(event.node.req, dir);
      const certName = "ssl_certificate.crt";
      const keyName = "ssl_certificate_key.key";
      try {
        const filename = `${body.caCert[0].newFilename}.tar`;
        const archivePath = path.parse(path.join(config.temp_folder, certName));
        fs.renameSync(body.caCert[0].filepath, path.join(dir, certName));
        fs.renameSync(body.siteCert[0].filepath, path.join(dir, keyName));
        await tar.c(
          {
            file: `${certLocation}/${filename}`,
            cwd: dir,
            // Keep the existing archive paths without the random request directory.
            prefix: archivePath.dir.slice(archivePath.root.length),
          },
          [certName, keyName],
        );
        return filename;
      } catch (error) {
        stagingError(error);
      }
    }, stagingError);

    let done = false;
    let count = 0;
    await sleep(10000);
    const file = fs.existsSync(`${certLocation}/cert_response.json`);

    // if no file throw error
    if (file) {
      while (!done && count <= 10) {
        const content = fs.readFileSync(`${certLocation}/cert_response.json`, "utf-8");
        const jsonContent = JSON.parse(content);

        if (jsonContent.filename === archiveName) {
          done = true;
        } else if (count === 10) {
          logger.error("Unable to Recieve Cert");
          throw createError({
            statusCode: 500,
            statusMessage: "Unable to Recieve Cert.",
          });
        }
        if (jsonContent.error.toLowerCase() !== "none") {
          logger.error("Error In Cert Response");
          throw createError({
            statusCode: 500,
            statusMessage: "Error In Cert Response.",
          });
        }
        await sleep(1000);
        count++;
      }
    } else {
      logger.error("Error Retrieving File");
      throw createError({
        statusCode: 500,
        statusMessage: "Error Retrieving File",
      });
    }
    logger.info({
      service: "Cert",
      message: `Cert Successfully Imported`,
    });
    return { success: true };
  } else {
    throw createError({
      statusCode: 401,
      statusMessage: "Insufficient Permissions.",
    });
  }
});

function stagingError(error: unknown): never {
  logger.error("Error Staging Cert directories", error);
  throw createError({
    statusCode: 500,
    statusMessage: "Error Staging Cert directories",
  });
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @param {import('http').IncomingMessage} req
 * @param {string} uploadDir
 */
function proccessNodeRequest(req: IncomingMessage, uploadDir: string): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    /** @see https://github.com/node-formidable/formidable/ */
    const form = formidable({
      uploadDir,
      multiples: true,
      maxFileSize: 350 * 1024 * 1024,
    });

    form.parse(req, (error, fields: Record<string, any>, files: Record<string, any>) => {
      if (error) {
        reject(error);
        return;
      }

      resolve({ ...fields, ...files });
    });
  });
}

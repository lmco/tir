import { z } from "zod";
import { H3String, H3OptionalString } from "./h3";

const digitsOnly = z.string().regex(/^\d+$/, { message: "Expected a whole number." });
const MAX_POSTGRES_INTEGER = 2147483647;
const positiveInt = z.number().int().positive();

export const BoundaryIdSchema = H3String.pipe(digitsOnly)
  .transform(Number)
  .pipe(positiveInt.max(MAX_POSTGRES_INTEGER));

export const BoundaryIdOptionalSchema = H3OptionalString.pipe(digitsOnly.optional())
  .transform((s) => (s === undefined ? undefined : Number(s)))
  .pipe(positiveInt.optional());

export const TokenIdSchema = H3String.pipe(digitsOnly)
  .transform(Number)
  .pipe(positiveInt.max(MAX_POSTGRES_INTEGER));

export const UserIdSchema = H3String.pipe(digitsOnly)
  .transform(Number)
  .pipe(positiveInt.max(MAX_POSTGRES_INTEGER));

export const IdentityIdSchema = H3String.pipe(digitsOnly)
  .transform(Number)
  .pipe(positiveInt.max(MAX_POSTGRES_INTEGER));

export const StigIdSchema = H3String.pipe(digitsOnly)
  .transform(Number)
  .pipe(positiveInt.max(MAX_POSTGRES_INTEGER));

export const StigIdNumberSchema = positiveInt.max(MAX_POSTGRES_INTEGER);

import { Prisma } from "@prisma/client";

/** The database already holds a row with these unique values. */
export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

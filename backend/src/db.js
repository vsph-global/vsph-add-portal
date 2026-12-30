import "dotenv/config";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import client from "@prisma/client";
import { databaseConfig } from "./config.js";

export const connectDatabase = (env = process.env) => new client.PrismaClient({
  adapter: new PrismaMariaDb(databaseConfig(env).options),
});

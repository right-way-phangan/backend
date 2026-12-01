/**
 * Контакт-бот: запрос на аренду жилья → ссылка на SabaiStay (RW аренду не ведёт),
 * но «аренда земли / leasehold / доходность / купить» — это покупка, не аренда.
 *
 * npx tsx --test src/lib/contact-rent.test.ts
 */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "../db/schema";
import type { AnyPgDatabase } from "./load";
import { handleContactUpdate, isRentalRequest } from "./contact-bot";

const CFG = { token: "test-token", ownerId: 196136221, siteUrl: "https://rightwaygroup.co" };
const CLIENT = 555000222;

test("запросы на аренду жилья распознаются (EN/RU/TH)", () => {
  for (const t of [
    "Hi, looking to rent a villa in Ban Tai for 3 months",
    "Do you have houses for rent?",
    "Хочу снять дом на зиму",
    "Ищу аренду жилья помесячно в Шри Тану",
    "Сколько стоит посуточно?",
    "หาบ้านเช่าที่พะงันครับ",
    "มีห้องเช่ารายเดือนไหม",
  ]) assert.equal(isRentalRequest(t), true, t);
});

test("покупка, leasehold и доходность — НЕ аренда", () => {
  for (const t of [
    "Интересует участок в аренду земли на 30 лет",
    "What is the rental yield of this villa?",
    "Хочу купить виллу и сдавать её в аренду",
    "Leasehold land in Haad Yao, 3 rai",
    "Какая доходность от аренды?",
    "สนใจเช่าที่ดินระยะยาว",
    "อยากซื้อบ้านให้เช่า",
    "Здравствуйте, интересует участок",
  ]) assert.equal(isRentalRequest(t), false, t);
});

function stubTelegram() {
  const sent: Array<{ method: string; chat_id: number; text?: string; parse_mode?: string }> = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: { body: string }) => {
    const method = String(url).split("/").pop()!;
    const body = JSON.parse(init.body) as { chat_id: number; text?: string; parse_mode?: string };
    sent.push({ method, chat_id: body.chat_id, text: body.text, parse_mode: body.parse_mode });
    return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }));
  }) as never;
  return { sent, restore: () => { globalThis.fetch = real; } };
}

const update = (id: number, text: string) =>
  ({
    update_id: id,
    message: {
      message_id: id * 10,
      chat: { id: CLIENT, type: "private" },
      from: { id: CLIENT, first_name: "Renter", is_bot: false },
      text,
    },
  }) as never;

let client: PGlite;
let db: AnyPgDatabase;
beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client, { schema }) as unknown as AnyPgDatabase;
  await migrate(db as never, { migrationsFolder: "./drizzle" });
});
afterEach(async () => {
  await client.close();
});

test("аренда: клиент получает ссылку на SabaiStay без Markdown, владелец — пометку 🏠", async () => {
  const tg = stubTelegram();
  try {
    await handleContactUpdate(db, update(1, "Хочу снять дом на зиму"), CFG);
  } finally {
    tg.restore();
  }
  const toClient = tg.sent.filter((s) => s.chat_id === CLIENT && s.method === "sendMessage");
  assert.equal(toClient.length, 1);
  assert.match(toClient[0].text ?? "", /sabaistay\.com\/\?utm_source=rightwaygroup\.co/);
  assert.equal(toClient[0].parse_mode, undefined, "подчёркивания в UTM ломают Markdown");
  const toOwner = tg.sent.filter((s) => s.chat_id === CFG.ownerId);
  assert.ok(toOwner.some((s) => s.method === "copyMessage"), "сообщение всё равно доставлено владельцу");
  assert.ok(toOwner.some((s) => /Похоже на аренду/.test(s.text ?? "")));
});

test("КОНТРОЛЬ: покупатель получает обычное приветствие, без SabaiStay", async () => {
  const tg = stubTelegram();
  try {
    await handleContactUpdate(db, update(2, "Здравствуйте, интересует участок"), CFG);
  } finally {
    tg.restore();
  }
  const toClient = tg.sent.filter((s) => s.chat_id === CLIENT && s.method === "sendMessage");
  assert.equal(toClient.length, 1);
  assert.doesNotMatch(toClient[0].text ?? "", /SabaiStay/);
});

import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Db } from "../db/client.js";
import {
  NotificationList, NotificationParams, NotificationQuery, Preferences, ReadAllBody, ReadBody, UnreadCount,
} from "../notifications/schemas.js";
import { countUnread, getPreferences, listNotifications, markAllRead, markRead, savePreferences } from "../notifications/service.js";
import { ErrorResponse } from "../rfqs/schemas.js";

const errors = { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse };
const tags = ["Notifications"];

/** Open to every role: people only reach their own notifications and preferences. */
export const notificationRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const me = (req: FastifyRequest) => ({ id: req.user.id, organizationId: req.organizationId });

  app.get(
    "/v1/notifications",
    { schema: { tags, summary: "Your notifications, newest first", querystring: NotificationQuery, response: { 200: NotificationList, ...errors } } },
    async (req) => listNotifications(db, me(req), req.query),
  );

  app.get(
    "/v1/notifications/unread-count",
    { schema: { tags, summary: "How many you haven't read", response: { 200: UnreadCount, ...errors } } },
    async (req) => countUnread(db, me(req)),
  );

  app.put(
    "/v1/notifications/:id",
    {
      schema: { tags, summary: "Mark one as read or unread", params: NotificationParams, body: ReadBody, response: { 200: UnreadCount, ...errors, 404: ErrorResponse } },
    },
    async (req) => markRead(db, me(req), req.params.id, req.body.read),
  );

  app.post(
    "/v1/notifications/read-all",
    { schema: { tags, summary: "Mark everything up to an id as read", body: ReadAllBody, response: { 200: UnreadCount, ...errors } } },
    async (req) => markAllRead(db, me(req), req.body.upTo),
  );

  app.get(
    "/v1/notifications/preferences",
    { schema: { tags, summary: "Which kinds you turned off", response: { 200: Preferences, ...errors } } },
    async (req) => getPreferences(db, me(req)),
  );

  app.put(
    "/v1/notifications/preferences",
    { schema: { tags, summary: "Turn kinds off or on, for new notifications", body: Preferences, response: { 200: Preferences, ...errors } } },
    async (req) => savePreferences(db, me(req), req.body),
  );
};

import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { requirePermission } from "../auth/hooks.js";
import {
  Customer, CustomerBody, CustomerDetail, CustomerIdParams, CustomerList, CustomerQuery, LinkCustomerBody,
} from "../customers/schemas.js";
import {
  createAndLink, createCustomer, getCustomer, linkRfqCustomer, listCustomers, setArchived, updateCustomer,
} from "../customers/service.js";
import type { Db } from "../db/client.js";
import { ErrorResponse, RfqDetail, RfqIdParams } from "../rfqs/schemas.js";
import { getRfq } from "../rfqs/service.js";

const errors = { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse };
const DUPLICATE_NOTE =
  "Names are unique per organization after lower-casing, turning & into \"and\" and dropping punctuation; " +
  "a duplicate is refused with 409 DUPLICATE_CUSTOMER and details.customerId of the existing customer.";

export const customerRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    "/v1/customers",
    {
      schema: {
        tags: ["Customers"],
        summary: "List or search customers, ordered by name",
        querystring: CustomerQuery,
        response: { 200: CustomerList, ...errors },
      },
    },
    async (req) => listCustomers(db, req.organizationId, req.query),
  );

  app.post(
    "/v1/customers",
    {
      preHandler: requirePermission("editCustomers"),
      schema: {
        tags: ["Customers"],
        summary: "Add a customer",
        description: DUPLICATE_NOTE,
        body: CustomerBody,
        response: { 201: Customer, ...errors, 409: ErrorResponse },
      },
    },
    async (req, reply) => reply.code(201).send(await createCustomer(db, req.organizationId, req.user.id, req.body)),
  );

  app.get(
    "/v1/customers/:id",
    {
      schema: {
        tags: ["Customers"],
        summary: "Get a customer with its RFQs and quotes",
        params: CustomerIdParams,
        response: { 200: CustomerDetail, ...errors, 404: ErrorResponse },
      },
    },
    async (req) => getCustomer(db, req.organizationId, req.params.id),
  );

  app.put(
    "/v1/customers/:id",
    {
      preHandler: requirePermission("editCustomers"),
      schema: {
        tags: ["Customers"],
        summary: "Replace a customer's details",
        description: `${DUPLICATE_NOTE} Quotes already created keep the details they were made with.`,
        params: CustomerIdParams,
        body: CustomerBody,
        response: { 200: Customer, ...errors, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req) => updateCustomer(db, req.organizationId, req.user.id, req.params.id, req.body),
  );

  for (const [action, archived] of [["archive", true], ["restore", false]] as const) {
    app.post(
      `/v1/customers/:id/${action}`,
      {
        preHandler: requirePermission("editCustomers"),
        schema: {
          tags: ["Customers"],
          summary: archived ? "Archive a customer" : "Restore an archived customer",
          description: archived
            ? "Archived customers are hidden from the list and can't be linked to new RFQs; RFQs already linked keep them."
            : undefined,
          params: CustomerIdParams,
          response: { 200: Customer, ...errors, 404: ErrorResponse },
        },
      },
      async (req) => setArchived(db, req.organizationId, req.user.id, req.params.id, archived),
    );
  }

  app.put(
    "/v1/rfqs/:id/customer",
    {
      preHandler: requirePermission("editRfqs"),
      schema: {
        tags: ["RFQs"],
        summary: "Link an RFQ to a customer, or unlink it",
        description:
          "The customer details written in the RFQ are kept as they are. Quotes created afterwards use the linked " +
          "customer's name, address and tax ID. 409 CUSTOMER_ARCHIVED if the customer is archived.",
        params: RfqIdParams,
        body: LinkCustomerBody,
        response: { 200: RfqDetail, ...errors, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req) => {
      await db.transaction((tx) => linkRfqCustomer(tx, req.organizationId, req.user.id, req.params.id, req.body.customerId));
      return getRfq(db, req.organizationId, req.params.id);
    },
  );

  app.post(
    "/v1/rfqs/:id/customer",
    {
      preHandler: [requirePermission("editRfqs"), requirePermission("editCustomers")],
      schema: {
        tags: ["RFQs"],
        summary: "Add a customer and link the RFQ to it",
        description: DUPLICATE_NOTE,
        params: RfqIdParams,
        body: CustomerBody,
        response: { 201: RfqDetail, ...errors, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req, reply) => {
      await createAndLink(db, req.organizationId, req.user.id, req.params.id, req.body);
      return reply.code(201).send(await getRfq(db, req.organizationId, req.params.id));
    },
  );
};

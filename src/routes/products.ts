import { requirePermission } from "../auth/hooks.js";
import { can } from "../auth/permissions.js";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Db } from "../db/client.js";
import { parseProductCsv } from "../products/import.js";
import {
  ImportBody, ImportResult, Product, ProductBody, ProductIdParams, ProductList, ProductQuery,
} from "../products/schemas.js";
import { createProduct, getProduct, importProducts, listProducts, updateProduct } from "../products/service.js";
import { ErrorResponse } from "../rfqs/schemas.js";

const errors = { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse };

export const productRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get(
    "/v1/products",
    {
      schema: {
        tags: ["Products"],
        summary: "List or search products, ordered by SKU",
        querystring: ProductQuery,
        response: { 200: ProductList, ...errors },
      },
    },
    async (req) => listProducts(db, req.organizationId, req.query, can(req.memberRole, "viewCosts")),
  );

  app.post(
    "/v1/products",
    {
      preHandler: requirePermission("editCatalogue"),
      schema: {
        tags: ["Products"],
        summary: "Add a product",
        description: "SKUs are unique within the organization, ignoring case.",
        body: ProductBody,
        response: { 201: Product, ...errors, 409: ErrorResponse },
      },
    },
    async (req, reply) => reply.code(201).send(await createProduct(db, req.organizationId, req.user.id, req.body)),
  );

  app.post(
    "/v1/products/import",
    {
      preHandler: requirePermission("editCatalogue"),
      schema: {
        tags: ["Products"],
        summary: "Add or update products from CSV",
        description:
          "Existing SKUs are overwritten, including with blank cells; costs stay if the file has no cost column. Products missing from the file are left alone. " +
          "If any line has a problem, nothing is imported.",
        body: ImportBody,
        response: { 200: ImportResult, ...errors },
      },
    },
    async (req) => importProducts(db, req.organizationId, req.user.id, parseProductCsv(req.body.csv)),
  );

  app.get(
    "/v1/products/:id",
    {
      schema: {
        tags: ["Products"],
        summary: "Get a product",
        params: ProductIdParams,
        response: { 200: Product, ...errors, 404: ErrorResponse },
      },
    },
    async (req) => getProduct(db, req.organizationId, req.params.id, can(req.memberRole, "viewCosts")),
  );

  app.put(
    "/v1/products/:id",
    {
      preHandler: requirePermission("editCatalogue"),
      schema: {
        tags: ["Products"],
        summary: "Replace a product's fields",
        params: ProductIdParams,
        body: ProductBody,
        response: { 200: Product, ...errors, 404: ErrorResponse, 409: ErrorResponse },
      },
    },
    async (req) => updateProduct(db, req.organizationId, req.user.id, req.params.id, req.body),
  );
};

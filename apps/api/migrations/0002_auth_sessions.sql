CREATE TABLE "app_sessions" (
	"sid" varchar PRIMARY KEY NOT NULL,
	"sess" json NOT NULL,
	"expire" timestamp (6) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oidc_login_attempts" (
	"state" text PRIMARY KEY NOT NULL,
	"session_id" text NOT NULL,
	"nonce" text NOT NULL,
	"verifier" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "app_sessions_expire_idx" ON "app_sessions" USING btree ("expire");--> statement-breakpoint
CREATE INDEX "oidc_login_attempts_expires_at_idx" ON "oidc_login_attempts" USING btree ("expires_at");
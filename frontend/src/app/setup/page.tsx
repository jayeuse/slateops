import type { Metadata } from "next";
import { ArrowRight, CircleAlert, Terminal } from "lucide-react";
import { SignedOutFrame } from "@/components/signed-out/signed-out-frame";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata: Metadata = { title: "Setup guide" };

export default function SetupPage() {
  return (
    <SignedOutFrame
      actions={
        <Button asChild variant="ghost" className="h-8 min-h-11 xl:min-h-8">
          <a href="/login">Back to sign in</a>
        </Button>
      }
    >
      <div className="mx-auto w-full max-w-3xl px-6 py-14 sm:py-16">
        <p className="text-action-text text-xs font-semibold tracking-[0.18em] uppercase">
          First deployment
        </p>
        <h1 className="mt-4 text-2xl font-semibold tracking-tight sm:text-3xl">
          Provision the administrator before you enter.
        </h1>
        <p className="text-muted-foreground mt-5 max-w-2xl text-lg leading-8">
          For security, Slate Operations does not expose an unauthenticated
          administrator-creation endpoint. Create the first administrator during
          deployment, then return here to sign in.
        </p>
        <Alert variant="warning" className="mt-8 flex gap-3">
          <CircleAlert className="mt-1 shrink-0" size={18} />
          <div>
            <p className="font-semibold">This is a deployment prerequisite</p>
            <p className="mt-1">
              The browser cannot complete this step by itself with the current
              API contract.
            </p>
          </div>
        </Alert>
        <Card className="mt-8">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Terminal size={17} className="text-muted-foreground" /> Supported
              local path
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-muted-foreground text-sm leading-6">
              Follow the root README for the supported installer or local
              development path. PostgreSQL starts before the API, Alembic
              applies the schema, and the identity bootstrap creates the first
              administrator.
            </p>
            <pre className="bg-muted text-foreground shadow-well rounded-concentric mt-4 overflow-x-auto border p-4 text-xs leading-6 [--r-inset:24px] [--r-parent:var(--radius-container)]">
              # Follow the platform setup guide for your installation # or
              development environment.
            </pre>
            <p className="text-muted-foreground mt-4 text-sm leading-6">
              The installer creates the first administrator during setup. For
              local development, use the documented bootstrap workflow, then
              return here to sign in.
            </p>
          </CardContent>
        </Card>
        <div className="mt-9">
          <Button asChild size="lg">
            <a href="/login">
              Continue to sign in <ArrowRight aria-hidden="true" />
            </a>
          </Button>
        </div>
      </div>
    </SignedOutFrame>
  );
}

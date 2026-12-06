import { Route, Switch } from "wouter-preact";
import { Home } from "./home.tsx";
import { NotFound } from "./not-found.tsx";

const home = /^\/(?:index\.html)?$/;

export function App() {
  return (
    <Switch>
      <Route path={home} component={Home} />
      <Route component={NotFound} />
    </Switch>
  );
}

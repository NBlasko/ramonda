import { Component, state } from "@ramonda/core";
import { label } from "./Label";
import { ThemeConsumer } from "./theme";

/** A component: the rules ask the checker about it, so measuring after them would find less here. */
export class Badge extends Component {
  theme = this.use(ThemeConsumer);
  @state count = 0;
  render() {
    return (
      <span className={this.theme.tone}>
        {label.id} {this.count}
      </span>
    );
  }
}

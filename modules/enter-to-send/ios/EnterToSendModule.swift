import ExpoModulesCore
import UIKit

public class EnterToSendModule: Module {
  public func definition() -> ModuleDefinition {
    Name("EnterToSend")

    View(EnterToSendView.self) {
      Events("onSubmit")
      Prop("enabled") { (view: EnterToSendView, enabled: Bool) in
        view.enabled = enabled
      }
    }
  }
}

/// Wraps the composer. While a text field inside it is focused, plain Return from a hardware
/// keyboard (Mac, iPad keyboard) fires onSubmit; Shift+Return falls through and inserts a newline.
/// The on-screen keyboard never triggers key commands, so touch typing is unchanged.
class EnterToSendView: ExpoView {
  let onSubmit = EventDispatcher()
  var enabled = true

  private lazy var returnCommand: UIKeyCommand = {
    let command = UIKeyCommand(input: "\r", modifierFlags: [], action: #selector(handleReturn))
    command.wantsPriorityOverSystemBehavior = true
    return command
  }()

  override var keyCommands: [UIKeyCommand]? {
    enabled ? [returnCommand] : nil
  }

  @objc private func handleReturn() {
    onSubmit([:])
  }
}

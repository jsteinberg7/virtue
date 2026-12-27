import AnyLanguageModel
import Testing
@testable import VirtueAgentKit

@Test func ollamaUsesItsOwnContextAndGenerationSettings() throws {
    let show: [String:Any] = [
        "capabilities":["completion","tools"],
        "model_info":["general.architecture":"fixture","fixture.context_length":131072],
        "details":["format":"gguf"]
    ]
    let processes: [String:Any] = ["models":[
        ["name":"fixture:small","context_length":2048],
        ["model":"fixture:latest","context_length":65536]
    ]]
    let loaded = LocalModels.loadedWindow(for:"fixture",in:processes)
    #expect(loaded == 65536)
    #expect(LocalModels.loadedWindow(for:"missing",in:processes) == nil)
    let warm = try LocalModels.ollamaConfiguration("fixture",info:show,loadedWindow:loaded)
    let cold = try LocalModels.ollamaConfiguration("fixture",info:show,loadedWindow:nil)
    #expect(warm.window == 65536 && warm.windowDescription.contains("loaded context window of 65536"))
    #expect(cold.windowDescription.contains("capacity of 131072") && cold.windowDescription.contains("has not reported"))
    #expect(!cold.windowDescription.contains(String(cold.window)))
    for config in [warm,cold] {
        let options = try #require(config.options[custom:OllamaLanguageModel.self])
        #expect(options["num_ctx"] == nil && options["num_predict"] == nil)
        #expect(config.options.maximumResponseTokens == nil)
        #expect(config.options.maximumToolRounds > 8)
    }
}

@Test func recognizesProviderContextErrorsWithoutEchoingTheirDetails() {
    let error = LoopbackTransport.contextError("prompt exceeds context length (private fixture)")
    #expect(error != nil && !String(describing:error).contains("private fixture"))
    #expect(LoopbackTransport.contextError("context canceled") == nil)
}

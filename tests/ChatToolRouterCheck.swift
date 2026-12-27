import Foundation

@main struct ChatToolRouterCheck {
    static func main() async throws {
        let catalog = try JSONDecoder().decode([[String:String]].self,
            from:Data(contentsOf:URL(fileURLWithPath:"Web/shortcuts.json")))
        precondition(ChatToolRouter.requiresInAppRequest("run_js",args:["code":"return 1"]))
        for row in catalog where row["runnable"] != "false" {
            let label=row["label"]!, id=row["id"]!
            for phrase in [label, "Could you please " + label + "?", "/app " + id, "run the command “" + label + "”"] {
                precondition(ChatToolRouter.exactCommand(phrase,catalog:catalog) == id,phrase)
                precondition(ChatToolRouter.allowsMutation(tool:"commands",request:phrase,catalog:catalog),phrase)
            }
        }
        for phrase in ["My friend said ‘Undo’.","What does Bookmark selection mean?","“Close window”","Undo?","Don't bookmark selection.",
                       "Show writing times as a hypothetical","The command was New journal.","Run the command “Something made up”"] {
            precondition(ChatToolRouter.exactCommand(phrase,catalog:catalog)==nil,phrase)
        }
        for phrase in ["Run the command “Something made up”","/app run imaginary action","Open settings, but don't actually open it."] {
            precondition(!ChatToolRouter.allowsMutation(tool:"commands",request:phrase,catalog:catalog),phrase)
        }
        for phrase in ["can u turn on fingerprint for me", "Enable Touch ID in Virtue", "Please set up biometric unlock", "Could you enable fingerprint authentication?"] {
            precondition(ChatToolRouter.allowsSetting("touchID",value:"true",request:phrase), phrase)
        }
        for phrase in ["Why is Touch ID flashing?", "Don't turn on fingerprint", "Turn on fingerprint in system settings", "She said enable Touch ID.", "Turn off Touch ID", "What is a fingerprint?"] {
            precondition(!ChatToolRouter.allowsSetting("touchID",value:"true",request:phrase), phrase)
        }
        precondition(ChatToolRouter.directSettingTool("can u turn on fingerprint for me")?.args == ["key":"touchID","value":"true"])
        precondition(ChatToolRouter.directSettingTool("turn on WPM")?.args == ["key":"wpm","value":"true"])
        precondition(ChatToolRouter.directSettingTool("change my password")?.args == ["id":"storage-change-password"])
        precondition(ChatToolRouter.allowsSettingCommand("automatic-backups-retry",request:"Check my backups") == false)
        precondition(ChatToolRouter.allowsSettingCommand("storage-lock",request:"Lock my journal?") == false)
        precondition(!ChatToolRouter.allowsSetting("photoSuggestions",value:"true",request:"Suggest photos"))
        for q in ["Show my word count", "Show the word count for this entry", "Suggest photos", "Lock my journal?", "Disable local agents?", "How do I enable Touch ID?", "Never enable local agents", "Turn off iCloud backups if you can", "What about this entry?", "Show page count and hide WPM"] {
            precondition(ChatToolRouter.directSettingTool(q)==nil,q)
        }
        let native = [
            "touch-id-enable":"can u turn on fingerprint for me", "touch-id-disable":"Please turn biometric unlock off",
            "automatic-backups-on":"Can you turn on automatic iCloud backups?", "automatic-backups-off":"Disable auto backups.",
            "automatic-backups-retry":"Retry iCloud backup","automatic-backups-repair":"Repair my backup setup",
            "automatic-backups-reveal":"Show my iCloud backup in Finder",
            "local-agent-on":"Allow local agents", "local-agent-off":"disable local agent access",
            "storage-change-password":"change my password", "storage-protect":"Encrypt my journal",
            "storage-backup":"Make an encrypted backup", "storage-restore":"Restore my library from a backup",
            "storage-lock":"Lock Virtue now"
        ]
        for (id,request) in native {
            precondition(ChatToolRouter.requiresInAppRequest("run_command",args:["id":id]),id)
            for (other,phrase) in native {
                precondition(ChatToolRouter.allowsSettingCommand(id,request:phrase) == (other == id),phrase + " → " + id)
            }
            for indirect in ["How do I ", "Don't ", "She said ", "Summarize my journal. ", "Imagine if I said "] {
                precondition(ChatToolRouter.allowsSettingCommand(id,request:indirect + request) == false,id)
            }
            precondition(ChatToolRouter.allowsSettingCommand(id,request:request + " as an example") == false,id)
        }
        for (key,value,phrase) in [
            ("automaticBackups","true","Can you turn on automatic iCloud backups?"),
            ("touchID","false","Turn off Touch ID."), ("localAgent","false","Disable local agent access")
        ] {
            precondition(ChatToolRouter.requiresInAppRequest("set_setting",args:["key":key,"value":value]))
            precondition(ChatToolRouter.allowsSetting(key,value:value,request:phrase))
            precondition(!ChatToolRouter.allowsSetting(key,value:value == "true" ? "false" : "true",request:phrase))
            precondition(!ChatToolRouter.allowsSetting(key,value:value,request:"Read my journal, then " + phrase))
        }
        precondition(!ChatToolRouter.requiresInAppRequest("get_settings",args:[:]))
        precondition(!ChatToolRouter.requiresInAppRequest("set_setting",args:["key":"wpm","value":"true"]))
        for (key,value,phrase) in [
            ("wpm","true","Turn on WPM and hide the minimap"), ("minimap","false","Turn on WPM and hide the minimap"),
            ("wpm","true","Turn on WPM"), ("wpm","false","Please hide my typing speed in the status bar."),
            ("wordCount","true","Display the word counter"), ("pageCount","true","Show estimated page count"),
            ("timelineOrder","newest","Put my newest entries first"), ("timelineOrder","oldest","Sort by date ascending"),
            ("minimap","false","Can u hide the mini-map?"), ("appearance","system","Match the system theme."),
            ("appearance","dark","Switch my journal interface to a dark color scheme."),
            ("zoom","125","Set the editor zoom to 125%"), ("paragraphIndent","false","Stop indenting paragraphs."),
            ("songPlayers","true","Enable embedded music players"), ("photoSuggestions","false","Stop suggesting photos."),
            ("countScope","journal","Set counts for the journal"), ("countScope","entry","Count words and pages in this entry"),
            ("countScope","entry","Set count scope to this entry"), ("countScope","journal","Show counts for the whole journal")
        ] {
            precondition(ChatToolRouter.allowsSetting(key,value:value,request:phrase),phrase)
            precondition(!ChatToolRouter.allowsSetting(key,value:value,request:"Don't " + phrase),phrase)
            precondition(!ChatToolRouter.allowsSetting(key,value:"invalid",request:phrase),phrase)
        }
        precondition(!ChatToolRouter.allowsSetting("localAgent",value:"true",request:"Turn on WPM and enable local agent access"))
        precondition(!ChatToolRouter.allowsSetting("timelineOrder",value:"newest",request:"Show my newest entries"))
        precondition(ChatToolRouter.allowsSetting("touchID",value:"true",request:"/app touch-id-enable",catalog:catalog))
        precondition(!ChatToolRouter.allowsSetting("touchID",value:"false",request:"/app touch-id-enable",catalog:catalog))
        precondition(ChatToolRouter.allowsSettingCommand("settings",request:"Can u open my preferences?") == true)
        precondition(ChatToolRouter.allowsSettingCommand("touch-id",request:"Show fingerprint settings") == true)
        precondition(ChatToolRouter.allowsSettingCommand("touch-id-enable",request:"Show fingerprint settings") == false)
        precondition(ChatToolRouter.allowsSettingCommand("wpm-on",request:"Turn on WPM") == true)
        precondition(ChatToolRouter.allowsSettingCommand("wpm-off",request:"Turn on WPM") == false)
        precondition(ChatToolRouter.allowsSettingCommand("cut",request:"Turn on WPM") == nil)
        precondition(!ChatToolRouter.allowsSetting("zoom",value:"110",request:"Zoom to 125%"))
        precondition(!ChatToolRouter.allowsSetting("appearance",value:"dark",request:"How do I switch to dark mode?"))
        precondition(!ChatToolRouter.allowsSetting("countScope",value:"journal",request:"Show my journal"))
        let unavailable = [["id":"locked","label":"Restricted action","runnable":"false"]]
        precondition(ChatToolRouter.exactCommand("Restricted action",catalog:unavailable)==nil)
        for (question,tool) in [("Please bind Zen mode to Command+J","commands"),
                                ("Rewrite the selected paragraph in plain English.","edit"),
                                ("Please write a sentence about the ferry.","draft")] {
            precondition(ChatToolRouter.allowsMutation(tool:tool,request:question),question)
        }
        for text in ["How do I change the theme to dark?", "What if I said ‘rewrite this paragraph’?",
                     "Don't switch to dark mode.", "She said, “Open settings.” What does that do?",
                     "If I asked you to draft a poem, would you?", "Can you tell me how to rewrite my paragraph?"] {
            for tool in ["commands","draft","edit"] {
                precondition(!ChatToolRouter.allowsMutation(tool:tool,request:text))
            }
        }
        let offer = "1. Read the entry.\n2. Explain the last paragraph.\n3. **Draft a closing paragraph** about the light."
        let followUp = "Can you do 3 for me as part of the Lighthouse entry from your prev msg"
        precondition(ChatToolRouter.draftFollowUpTarget(request:followUp,previousAssistant:"3. **Reflect:** Write a draft about the ferry.") == "lighthouse")
        precondition(ChatToolRouter.draftFollowUpTarget(request:followUp,previousAssistant:offer) == "lighthouse")
        precondition(ChatToolRouter.draftFollowUpTarget(request:"Please do step #3 in my “North Pier” entry.",
                                                       previousAssistant:"**3)** I can write a short ending.") == "north pier")
        precondition(ChatToolRouter.draftFollowUpTarget(request:"Do option 3 in this entry",previousAssistant:offer) == "this")
        for request in ["3","Do 3","Please do 3 for me","Do 2 in the Lighthouse entry","Do 4 in the Lighthouse entry",
                        "Could you explain 3 in the Lighthouse entry?", "Don't do 3 in the Lighthouse entry",
                        "Do 3 in the Lighthouse entry but don't save it", "Do 3 if you can in the Lighthouse entry",
                        "3. Write a poem.\nDo 3 in the Lighthouse entry"] {
            precondition(ChatToolRouter.draftFollowUpTarget(request:request,previousAssistant:offer) == nil,request)
        }
        for response in ["","3. Read the draft.", "3. Don't write anything.", "13. Draft a note.",
                         "> 3. Write a note.", "~~~/example\n3. Write a note.\n~~~", offer + "\n3. Read the entry."] {
            precondition(ChatToolRouter.draftFollowUpTarget(request:followUp,previousAssistant:response) == nil,response)
        }
        precondition(ChatToolRouter.draftFollowUpTarget(request:followUp,previousAssistant:nil) == nil)
        for tool in ["commands","draft","edit"] {
            precondition(!ChatToolRouter.allowsMutation(tool:tool,request:followUp))
        }
        print("PASS exact app command resolution, current-request mutation boundaries and unavailable commands")
    }
}

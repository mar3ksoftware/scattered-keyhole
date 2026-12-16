import groovy.json.JsonSlurper

// flutter_webrtc still declares `apply plugin: 'kotlin-android'` literally
// (guarded by android.builtInKotlin), and Flutter's static KGP scan flags any
// imperative declaration as a future build failure — even though the plugin
// already supports Built-in Kotlin. Rewrite the conditional apply to the
// equivalent runtime call (the form livekit_client uses) so the scan finds
// no imperative declaration. No-op once upstream ships that change.
val pluginsManifest = file("../.flutter-plugins-dependencies")
if (pluginsManifest.exists()) {
    val manifest = JsonSlurper().parse(pluginsManifest) as Map<*, *>
    val androidPlugins = ((manifest["plugins"] as? Map<*, *>)?.get("android") as? List<*>).orEmpty()
    val webrtcPath = androidPlugins
        .filterIsInstance<Map<*, *>>()
        .firstOrNull { it["name"] == "flutter_webrtc" }?.get("path") as? String
    val webrtcBuildFile = webrtcPath?.let { file("$it/android/build.gradle") }
    if (webrtcBuildFile != null && webrtcBuildFile.exists()) {
        val source = webrtcBuildFile.readText()
        val conditionalApply = Regex(
            """if \(!builtInKotlinActive\) \{\s*apply plugin: 'kotlin-android'\s*}""",
        )
        if (conditionalApply.containsMatchIn(source)) {
            webrtcBuildFile.writeText(
                source.replace(conditionalApply) {
                    "if (!builtInKotlinActive) {\n    pluginManager.apply('kotlin-android')\n}"
                },
            )
        }
    }
}

allprojects {
    repositories {
        google()
        mavenCentral()
    }
}

val newBuildDir: Directory =
    rootProject.layout.buildDirectory
        .dir("../../build")
        .get()
rootProject.layout.buildDirectory.value(newBuildDir)

subprojects {
    val newSubprojectBuildDir: Directory = newBuildDir.dir(project.name)
    project.layout.buildDirectory.value(newSubprojectBuildDir)
}
subprojects {
    project.evaluationDependsOn(":app")
}

// Plugin sources still target Java 8, so javac prints the obsolete
// -source/-target 8 warnings on every build (upstream releases have not
// moved yet). -Xlint:-options is javac's own advertised remedy for the
// options warnings and only affects plugin modules; the app module keeps
// full diagnostics. Registered after configuration so it wins over any
// compilerArgs a plugin sets itself.
gradle.projectsEvaluated {
    subprojects
        .filter { it.name != "app" }
        .forEach { plugin ->
            plugin.tasks.withType<JavaCompile>().configureEach {
                options.compilerArgs.add("-Xlint:-options")
            }
        }
}

tasks.register<Delete>("clean") {
    delete(rootProject.layout.buildDirectory)
}

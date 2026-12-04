plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.sing.karaoke"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.sing.karaoke"
        minSdk = 26
        targetSdk = 35
        // 버전 관리: 기능 추가 시 versionName(MAJOR.MINOR.PATCH)과 versionCode(+1)를 함께 올리고 CHANGELOG.md에 기록
        versionCode = 3
        versionName = "1.0.2"
    }

    buildFeatures {
        buildConfig = true
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // 개인용 배포: 별도 서명키가 없으면 디버그 키로 서명
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.webkit:webkit:1.12.1")
}
